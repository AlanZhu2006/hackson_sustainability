/* Flat, little-endian xyzi point clouds. Real datasets remain untouched;
   the deterministic preview is clearly marked as illustrative in metadata. */
const DATA_ROOT = new URL('../../data/', import.meta.url);
const LOCAL_DEV=/^(localhost|127\.0\.0\.1|\[::1\])$/.test(globalThis.location?.hostname || '');
const ID = /^[a-zA-Z0-9_-]+$/;
const SYNTHETIC_CACHE = new Map();
const NYC = {id: 'nyc', name: 'New York · Midtown', country: 'USA'};
const abortError = signal => signal?.reason || new DOMException('Request aborted', 'AbortError');

function assertNotAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}

async function fetchFile(name, signal) {
  assertNotAborted(signal);
  const response = await fetch(new URL(name, DATA_ROOT), {cache: LOCAL_DEV?'no-store':'default', signal});
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response;
}

// On the demo's Python static server, check its directory first. This avoids
// intentional 404s (and therefore noisy browser console errors) while engine
// output is being written. On other static hosts, use the documented paths.
async function filesPublished(signal) {
  // Only the local development server exposes a directory listing.
  if (!LOCAL_DEV) return null;
  try {
    const r = await fetch(DATA_ROOT, {cache: 'no-store', signal});
    if (!r.ok || !/text\/html/i.test(r.headers.get('content-type') || '')) return null;
    const body = await r.text();
    if (!/<title>\s*Directory listing for/i.test(body)) return null;
    const doc = new DOMParser().parseFromString(body, 'text/html');
    const names = new Set();
    for (const node of doc.querySelectorAll('a[href]')) {
      try { names.add(decodeURIComponent(node.getAttribute('href')).replace(/^\.\//, '')); }
      catch (_) { /* malformed link */ }
    }
    return names;
  } catch (_) {
    assertNotAborted(signal);
    return null;
  }
}

export async function listCities({signal} = {}) {
  try {
    const files = await filesPublished(signal);
    if (files && !files.has('cities.json')) return [NYC];
    const json = await (await fetchFile('cities.json', signal)).json();
    // Both the documented list of ids and metadata-bearing lists are accepted.
    let entries = Array.isArray(json) ? json : json.cities ?? json.ids ?? json;
    if (!Array.isArray(entries) && entries && typeof entries === 'object') {
      entries = Object.entries(entries).map(([id, entry]) => typeof entry === 'string' ? {id, name: entry} : {id, ...entry});
    }
    if (!Array.isArray(entries)) return [NYC];
    const cities = entries
      .map(c => typeof c === 'string' ? {id: c, name: c === 'nyc' ? NYC.name : c} : c)
      .filter(c => c && typeof c.id === 'string' && ID.test(c.id))
      .map(c => ({...c, name: c.name || (c.id === 'nyc' ? NYC.name : c.id)}));
    return cities.length ? cities : [NYC];
  } catch (_) {
    assertNotAborted(signal);
    return [NYC];
  }
}

export function unpackRows(buffer, expectedCount, format = 'float32', scale = 0.1) {
  const compact = format === 'int16x4-v2';
  if (!compact && !String(format).startsWith('float32')) throw new Error('Unsupported splat format: '+format);
  if (compact && (!Number.isFinite(scale) || scale <= 0)) throw new Error('Invalid splat_scale.');
  const rowBytes = compact ? 8 : 16;
  if (!buffer.byteLength || buffer.byteLength % rowBytes !== 0) {
    throw new Error(`Splat binary is empty or has an incomplete ${rowBytes}-byte row.`);
  }
  const count = buffer.byteLength / rowBytes;
  if (!Number.isInteger(expectedCount) || expectedCount <= 0 || count !== expectedCount) {
    throw new Error(`Splat cloud is incomplete: expected ${expectedCount} rows, received ${count}.`);
  }
  // Normalize both formats to the renderer's Float32 xyzi interface.
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  let data;
  if (compact) {
    data = new Float32Array(count * 4);
    const view = new DataView(buffer);
    for (let i=0;i<data.length;i+=4) {
      const offset=i*2;
      data[i]=view.getInt16(offset,true)*scale;
      data[i+1]=view.getInt16(offset+2,true)*scale;
      data[i+2]=view.getInt16(offset+4,true)*scale;
      data[i+3]=view.getInt16(offset+6,true)/10000;
    }
  } else if (littleEndian) data = new Float32Array(buffer);
  else {
    data = new Float32Array(count * 4);
    const view = new DataView(buffer);
    for (let i = 0; i < data.length; i++) data[i] = view.getFloat32(i * 4, true);
  }
  let roofs = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [x, y, z, irr] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(irr) ||
        (irr !== -1 && (irr < -1e-6 || (!compact && irr > 1.20001)))) {
      throw new Error(`Corrupt splat at row ${i / 4}.`);
    }
    if (irr >= 0) roofs++;
  }
  if (!roofs) throw new Error('The dataset does not contain rooftops.');
  return data;
}

export async function loadCity(cityId = 'nyc', {signal, fallback = true} = {}) {
  const id = typeof cityId === 'string' && ID.test(cityId) ? cityId : 'nyc';
  try {
    const files = await filesPublished(signal);
    const metaName = `${id}_meta.json`;
    if (files && !files.has(metaName)) throw new Error('City metadata is not yet published.');
    const meta = await (await fetchFile(metaName, signal)).json();
    if (!meta || typeof meta !== 'object') throw new Error('Invalid city metadata.');
    if (!Number.isFinite(Number(meta.splat_res_m)) || Number(meta.splat_res_m) <= 0) {
      throw new Error('Splat metadata is not yet published.');
    }
    // A metadata entry may be a bare filename or path. All cloud files are
    // served from the local data directory; never fetch outside it.
    const binaryName = String(meta.splat_bin || `${id}_splats.bin`).split('/').pop();
    if (!/^[a-zA-Z0-9_-]+\.bin$/.test(binaryName)) throw new Error('Invalid splat filename.');
    if (files && !files.has(binaryName)) throw new Error('Splat binary is not yet published.');
    const bin = await fetchFile(binaryName, signal);
    const data = unpackRows(await bin.arrayBuffer(), Number(meta.splat_count), meta.splat_format || 'float32', Number(meta.splat_scale ?? 0.1));
    assertNotAborted(signal);
    return {
      data,
      meta: {...meta, id: meta.id || id, name: meta.name || (id === 'nyc' ? NYC.name : id),
        splat_count: data.length / 4, splat_res_m: Number(meta.splat_res_m)},
      synthetic: false
    };
  } catch (error) {
    assertNotAborted(signal);
    if (!fallback) throw error;
    return {...generateSyntheticCity(id), error: error.message || String(error)};
  }
}

/** A convincing synthetic 2.5D Midtown-like city with no network dependencies.
 *  Data order matches the real binary exactly. Irradiance is an illustrative
 *  directional-horizon proxy, NOT a simulation or an annual energy estimate. */
export function generateSyntheticCity(id = 'nyc') {
  if (SYNTHETIC_CACHE.has(id)) return SYNTHETIC_CACHE.get(id);
  let seed = 0x9276b53a;
  const random = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const between = (a, b) => a + (b - a) * random();
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const res = 2.5;
  const gridWidth = 720, gridHeight = 784;
  const width = gridWidth * res, height = gridHeight * res;
  const heights = new Float32Array(gridWidth * gridHeight);
  const lotStyles = new Float32Array(heights.length);
  const floorIndex = (p, length, bound) => clamp(Math.floor((p + length / 2) / res), 0, bound - 1);
  let buildingCount = 0;

  function stamp(x0, y0, x1, y1, z, style) {
    if (x1 <= x0 || y1 <= y0) return;
    const ix0 = floorIndex(x0, width, gridWidth), ix1 = floorIndex(x1, width, gridWidth);
    const iy0 = floorIndex(y0, height, gridHeight), iy1 = floorIndex(y1, height, gridHeight);
    for (let iy = iy0; iy <= iy1; iy++) {
      const row = iy * gridWidth;
      for (let ix = ix0; ix <= ix1; ix++) {
        const idx = row + ix;
        if (heights[idx] >= z) continue;
        heights[idx] = z;
        lotStyles[idx] = style;
      }
    }
  }

  // Manhattan-style long east-west blocks, narrower cross streets, and a
  // dense central collection of setback towers above mixed-height buildings.
  const blockW = 210, blockD = 75;
  for (let bx = -4; bx <= 4; bx++) for (let by = -12; by <= 12; by++) {
    const xCenter = bx * blockW;
    const yCenter = by * blockD;
    // Edge taper creates open spaces and an articulated, neither random nor
    // monotonous skyline. Several empty park/plaza blocks break the grid.
    if (Math.abs(bx) === 4 && Math.abs(by) > 8) continue;
    if ((bx === -2 && by >= 6 && by <= 8) || (bx === 1 && by === -7) ||
        (bx === -1 && by === 1) || (bx === 3 && by > 9) || random() < .045) continue;
    const density = Math.exp(-((xCenter / 1000) ** 2 + (yCenter / 1000) ** 2));
    const west = xCenter - 87, north = yCenter - 27;
    const colCount = random() < .59 ? 4 : 3;
    const rowCount = random() < .68 ? 2 : 1;
    const fractions = Array.from({length: colCount}, () => between(.78, 1.22));
    const totalFractions = fractions.reduce((a, b) => a + b, 0);
    let x = west;
    for (let col = 0; col < colCount; col++) {
      const cellW = 174 * fractions[col] / totalFractions;
      for (let row = 0; row < rowCount; row++) {
        if (random() < .075 + (1-density)*.1) continue;
        const cellD = 54 / rowCount;
        const y = north + row * cellD;
        const x0 = x + between(2.2, 4.2), x1 = x + cellW - between(2, 7);
        const y0 = y + between(1.3, 3.0), y1 = y + cellD - between(1.4, 3.5);
        const w = x1-x0, d = y1-y0;
        const lucky = random();
        let h = between(12, 41);
        if (lucky < .27 + density*.21) h = between(32, 70 + 27*density);
        if (lucky < .055 + density*.11 && d > 18) h = between(90, 120 + 155*density);
        // Three iconic hero towers, without copying actual architectural
        // designs. Each is a stacked abstract silhouette with roof setbacks.
        if (bx === 0 && by === 0 && col === 1 && row === 0) h = 335;
        if (bx === 1 && by === -1 && col === 1 && row === 1) h = 262;
        if (bx === -1 && by === -5 && col === 0 && row === 0) h = 245;
        h = Math.round(h / 3) * 3;
        const style = between(-.075, .065);
        buildingCount++;
        if (h < 55 || w < 25 || d < 15 || random() < .34) {
          stamp(x0,y0,x1,y1,h,style);
          // Low-rise roof details (elevator housings, plant rooms) add the
          // stepped silhouettes visible in the point cloud from above.
          if (w > 27 && d > 14 && random() < .42) {
            const mx = x0 + w*between(.18,.50), my = y0 + d*between(.15,.4);
            stamp(mx,my,Math.min(x1-1,mx+w*.20),Math.min(y1-1,my+d*.28),h+between(4,8),style);
          }
        } else {
          // A visible podium, narrower middle tier and upper setback.
          const podium = Math.min(h*.6, between(14, 33));
          stamp(x0,y0,x1,y1,podium,style);
          const insetX = w*between(.09, .17), insetY = d*between(.09,.14);
          stamp(x0+insetX,y0+insetY,x1-insetX,y1-insetY,h*.78,style);
          const capX = insetX+w*between(.08,.15), capY = insetY+d*between(.05,.11);
          stamp(x0+capX,y0+capY,x1-capX,y1-capY,h,style);
          if (h > 190 && random() < .67) {
            // Small penthouse crown, not a line of stray splats.
            stamp((x0+x1)/2-4,(y0+y1)/2-3,(x0+x1)/2+4,(y0+y1)/2+3,h+between(6,14),style);
          }
        }
      }
      x += cellW;
    }
  }

  // Sparse, increasingly long sample steps approximate directional horizon
  // occlusion. It gives coherent shadow gradients and roof-to-roof variation
  // without claiming real annual ray-traced irradiation in the preview.
  const directions = [-79,-53,-27,0,27,53,79];
  const directionWeights = [.06,.13,.18,.26,.18,.13,.06];
  const rayOffsets = directions.map(deg => {
    const rad = deg * Math.PI / 180;
    return [2,5,9,15,23,34,49,68,91,120].map(step => [Math.round(Math.sin(rad)*step), -Math.round(Math.cos(rad)*step), 1/(step*res)]);
  });
  const angle = -28 * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const out = new Float32Array(heights.length * 4);
  let roofCount = 0, solarSum = 0;
  let p = 0;
  for (let iy = 0; iy < gridHeight; iy++) for (let ix = 0; ix < gridWidth; ix++) {
    const idx = iy*gridWidth+ix;
    const z = heights[idx];
    const x = (ix+.5)*res - width/2, y = (iy+.5)*res - height/2;
    // Rotate the city grid so that the coordinate frame is east/north.
    out[p++] = x*c-y*s;
    out[p++] = x*s+y*c;
    out[p++] = z;
    if (z < .1) { out[p++] = -1; continue; }
    let totalLoss = 0;
    for (let a = 0; a < rayOffsets.length; a++) {
      let maxSlope = 0;
      for (const [dx,dy,invDist] of rayOffsets[a]) {
        const sx = ix+dx, sy = iy+dy;
        if (sx < 0 || sx >= gridWidth || sy < 0 || sy >= gridHeight) continue;
        maxSlope = Math.max(maxSlope, (heights[sy*gridWidth+sx] - z)*invDist);
      }
      // Slope corresponds to horizon elevation. The proxy smoothly reduces
      // direct illumination rather than painting binary point noise.
      totalLoss += directionWeights[a] * Math.min(.91, maxSlope*.75);
    }
    const noise = Math.sin(ix*.17 + iy*.13) * .012 + Math.cos(iy*.27 - ix*.07) * .009;
    const irr = clamp(.96 - .84*totalLoss + lotStyles[idx] + noise, .15, 1.07);
    out[p++] = irr;
    roofCount++;
    solarSum += irr;
  }
  const unshaded = 1470;
  const roofArea = roofCount * res * res;
  const meanRel = solarSum / Math.max(1, roofCount);
  const pvKwp = roofArea * .60 * .21;
  const annualMWh = pvKwp * unshaded * meanRel * .80 / 1000;
  const meta = {
    id, name: id === 'nyc' ? NYC.name : 'Illustrative city',
    splat_count: out.length / 4,
    splat_res_m: res,
    splat_bin: null,
    unshaded_kwh_m2_year: unshaded,
    engine: 'Synthetic preview · illustrative horizon shading (not ray-traced)',
    synthetic: true,
    totals: {
      n_buildings: buildingCount, roof_area_m2: roofArea,
      pv_kwp: pvKwp, annual_mwh: annualMWh,
      homes_powered: annualMWh / 10,
      co2_t: annualMWh * .40,
      avg_shade_loss: 1-meanRel
    }
  };
  const result = {data: out, meta, synthetic: true};
  SYNTHETIC_CACHE.set(id, result);
  return result;
}
