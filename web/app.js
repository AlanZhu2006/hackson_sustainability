/* SolarTwin • Static, client-side dashboard. 2025 energy data are immutable;
   the sun controls change visualization lighting, not annual energy totals. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const set = (id, value) => { $(id).textContent = String(value); };
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const finite = (n, fallback = 0) => Number.isFinite(Number(n)) && n !== null && n !== '' ? Number(n) : fallback;
  const nonneg = (n, fallback = 0) => Math.max(0, finite(n, fallback));
  const fmt = (n, digits = 0) => new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  }).format(finite(n));
  const compact = (n, digits = 1) => {
    n = finite(n);
    for (const [factor, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
      if (Math.abs(n) >= factor) return fmt(n / factor, Math.abs(n / factor) >= 100 ? 0 : digits) + unit;
    }
    return fmt(n, Math.abs(n) < 10 && n % 1 !== 0 ? digits : 0);
  };
  const currency = n => '$' + compact(n, 2);
  const energy = mwh => mwh >= 1000 ? fmt(mwh / 1000, mwh >= 100000 ? 1 : 2) + ' GWh' : fmt(mwh, mwh < 100 ? 1 : 0) + ' MWh';
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const icon = name => '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  const RAD = Math.PI / 180;
  const LOCAL_DEV=/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const timeoutSignal=ms=>{
    if(typeof AbortSignal.timeout==='function')return AbortSignal.timeout(ms);
    const controller=new AbortController();setTimeout(()=>controller.abort(),ms);return controller.signal;
  };
  const YEAR = 2025;
  const DAY_MS = 86400000;
  const DATE_START = Date.UTC(YEAR, 0, 1);
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const ASSUMPTIONS = Object.freeze({
    panel_eff: .21, usable_frac: .60, perf_ratio: .80, capex_per_kwp: 1500,
    elec_price: .20, grid_co2_kg_kwh: .40, home_kwh: 10000
  });
  const PALETTE = [[50,34,105], [110,37,140], [181,44,131], [237,96,79], [255,180,82], [255,243,164]];
  const SELECT_COLOR = [70, 231, 185, 255];
  const SAMPLE_CITIES = [{id:'nyc-mock',name:'New York · Midtown',country:'USA'}];
  const S = {
    map: null, overlay: null, lighting: null, sun: null, ambient: null, layers: [],
    cities: [], city: null, meta: null, buildings: [], parts: [], ranks: [],
    selected: new Set(), selectedOutlines: [], inspected: null, hovered: null, range: [0, 1600],
    budget: 0, spent: 0, selectedTotals: null, planVersion: 0,
    day: 172, minute: 480, playing: false, paused: false, playFrame: 0,
    story: null, storyTimeouts: [], mock: true, raster: null, rasterURL: null, rasterView: false, rasterCamera: null,
    cityToken: 0, countups: new Map(), ready: false
  };

  // ----------------------------- Data ----------------------------------
  async function getJSON(url, options = {}) {
    // Avoid using a stale cached cities list while the engine publishes files.
    const response = await fetch(url, {cache:LOCAL_DEV?'no-store':'default', ...options});
    if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
    return response.json();
  }

  let manifestRequest=null,manifestAt=0;
  function listCities(){
    if(manifestRequest&&Date.now()-manifestAt<3000)return manifestRequest;
    manifestAt=Date.now();manifestRequest=readPublishedCities();
    return manifestRequest;
  }
  async function readPublishedCities() {
    let publishedFiles = null;
    // Python's static demo server exposes its directory listing. Check it first
    // to avoid expected 404s during the parallel engine build. On other servers,
    // just attempt the documented JSON endpoint.
    try {
      // GitHub Pages does not serve directory listings; trust cities.json there.
      if (!LOCAL_DEV) return await readCityManifest();
      const response = await fetch('../data/', {cache:'no-store', signal:timeoutSignal(4000)});
      if (response.ok && (response.headers.get('content-type') || '').includes('text/html')) {
        const listing = await response.text();
        if (/Directory listing for/i.test(listing)) {
          const links = new DOMParser().parseFromString(listing,'text/html').querySelectorAll('a[href]');
          publishedFiles = new Set(Array.from(links,a=>decodeURIComponent(a.getAttribute('href')).replace(/^\.\//,'')));
          if (!publishedFiles.has('cities.json')) return null;
        }
      }
    } catch (_) { /* non-directory server: continue to file */ }
    return readCityManifest(publishedFiles);
  }

  async function readCityManifest(publishedFiles = null) {
    try {
      const result = await getJSON('../data/cities.json', {signal:timeoutSignal(4500)});
      const rows = Array.isArray(result) ? result : result.cities || result.ids || [];
      return rows.map(c=>typeof c==='string'?{id:c,name:c}:c).filter(c => c && typeof c.id==='string' && /^[a-zA-Z0-9_-]+$/.test(c.id) && c.name &&
        (!publishedFiles || (publishedFiles.has(c.id+'_meta.json') && publishedFiles.has(c.id+'_buildings.geojson'))));
    } catch (_) { return null; }
  }

  const metaCache=new Map();
  async function getCityMeta(id) {
    const cached=metaCache.get(id);
    if(cached && Date.now()-cached.at<25000)return cached.promise;
    const promise=getJSON('../data/'+encodeURIComponent(id)+'_meta.json',{signal:timeoutSignal(20000)});
    const entry={at:Date.now(),promise};
    metaCache.set(id,entry);
    try{return await promise;}catch(error){if(metaCache.get(id)===entry)metaCache.delete(id);throw error;}
  }

  function colorFor(value, range = S.range) {
    const t = clamp((finite(value) - range[0]) / Math.max(1, range[1] - range[0]), 0, 1) * (PALETTE.length - 1);
    const i = Math.min(PALETTE.length - 2, Math.floor(t));
    const f = t - i;
    return [...PALETTE[i].map((v,j) => Math.round(v + (PALETTE[i+1][j] - v) * f)), 255];
  }

  // Deterministic synthetic blocks, laid out along Manhattan's rotated street
  // grid. This is explicitly marked "DEMO DATA" and never mixed with real data.
  function mockCity() {
    let seed = 12716;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const lon = -73.9857, lat = 40.7546, lonM = 111320 * Math.cos(lat * RAD);
    const angle = 29 * RAD;
    // Local x is across the avenues, y along the avenues (NNE).
    const lngLat = (x, y) => [
      lon + (x * Math.cos(angle) + y * Math.sin(angle)) / lonM,
      lat + (-x * Math.sin(angle) + y * Math.cos(angle)) / 111320
    ];
    const features = [];
    const coordinates = [];
    let id = 1;
    const total = {
      n_buildings:0, roof_area_m2:0, usable_area_m2:0, pv_kwp:0,
      annual_mwh:0, homes_powered:0, co2_t:0, capex_usd:0,
      avg_shade_loss:0, unshaded_mwh:0
    };
    const peakLat = 40.7546, peakGHI = 1470;
    for (let bx = -3; bx <= 3; bx++) {
      for (let by = -10; by <= 10; by++) {
        // A few parks/open plazas rather than a uniformly filled grid.
        if ((bx === 0 && by === -5) || (bx === -1 && by === 7) || (bx === 1 && by === 8) || rand() < .055) continue;
        const blockX = bx * 226 - 100;
        const blockY = by * 82 - 27;
        const cols = rand() > .32 ? 4 : 3;
        const rows = rand() > .44 ? 2 : 1;
        const widths = Array.from({length:cols}, () => .75 + rand() * .5);
        const totalWidths = widths.reduce((a,b) => a+b,0);
        let cursorX = blockX;
        for (let cx = 0; cx < cols; cx++) {
          const colWidth = 203 * widths[cx] / totalWidths;
          for (let cy = 0; cy < rows; cy++) {
            if (rand() < .13) continue;
            const cellDepth = 56 / rows;
            const x0 = cursorX + 1.6 + rand() * 3.8;
            const y0 = blockY + cy * cellDepth + 1.4 + rand() * 2.2;
            const w = colWidth - 6 - rand()*4;
            const d = cellDepth - 4 - rand()*3.2;
            if (w < 8 || d < 8) continue;
            const x1 = x0 + w, y1 = y0 + d;
            const dist = Math.hypot((bx*226)/1.3, by*82);
            const density = Math.max(.12, 1 - dist / 1150);
            const r = rand();
            let height = 13 + rand() * 42;
            if (r < .10 + density * .13) height = 75 + Math.pow(rand(),1.25) * (185 * density + 90);
            else if (r < .46 + density*.14) height = 37 + rand() * 86;
            if (cx === 1 && cy === 0 && bx === 0 && by === 0) height = 305;
            if (cx === 2 && cy === 0 && bx === -1 && by === -3) height = 235;
            height = Math.round(height);
            const area = w*d;
            const shade = clamp(.038 + (1 - Math.min(1, height / 150)) * (.12 + rand() * .48) * (.6 + density*.45) + rand()*.065, .025, .75);
            const yieldKwh = peakGHI * (1 - shade);
            const usable = area * ASSUMPTIONS.usable_frac;
            const kwp = usable * ASSUMPTIONS.panel_eff;
            const pv = yieldKwh * kwp * ASSUMPTIONS.perf_ratio;
            const capex = kwp * ASSUMPTIONS.capex_per_kwp;
            const co2 = pv * ASSUMPTIONS.grid_co2_kg_kwh / 1000;
            const ring = [[x0,y0],[x1,y0],[x1,y1],[x0,y1],[x0,y0]].map(p => lngLat(...p));
            coordinates.push(...ring);
            const prop = {
              id:'ST-' + String(id++).padStart(4,'0'),
              h:height, area_m2:Math.round(area), usable_m2:Math.round(usable),
              yield_kwh_m2:Math.round(yieldKwh), shade_loss:shade, pv_kwp:kwp,
              pv_kwh:pv, capex_usd:capex, payback_yr:capex / Math.max(1,pv * ASSUMPTIONS.elec_price),
              co2_t:co2, rank:0
            };
            features.push({type:'Feature', geometry:{type:'Polygon',coordinates:[ring]},properties:prop});
            total.roof_area_m2 += area;
            total.usable_area_m2 += usable;
            total.pv_kwp += kwp;
            total.annual_mwh += pv/1000;
            total.co2_t += co2;
            total.capex_usd += capex;
            total.unshaded_mwh += peakGHI * kwp * ASSUMPTIONS.perf_ratio/1000;
          }
          cursorX += colWidth;
        }
      }
    }
    features.sort((a,b) => a.properties.payback_yr - b.properties.payback_yr)
      .forEach((f,i) => {f.properties.rank=i+1;});
    total.n_buildings = features.length;
    total.homes_powered = total.annual_mwh * 1000 / ASSUMPTIONS.home_kwh;
    total.avg_shade_loss = 1 - total.annual_mwh/total.unshaded_mwh;
    const bounds = coordinates.reduce((b,p) => [Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])], [Infinity,Infinity,-Infinity,-Infinity]);
    const monthlyWeights = [.051,.059,.084,.096,.110,.118,.119,.104,.087,.074,.054,.044];
    const weightSum = monthlyWeights.reduce((a,b) => a+b,0);
    const meta = {
      id:SAMPLE_CITIES[0].id,name:SAMPLE_CITIES[0].name,center:[lon,lat],zoom:14.68,pitch:52,bearing:-30,
      bbox:bounds,lat:peakLat,lon,tz_offset_h:-5,totals:total,
      monthly_mwh:monthlyWeights.map(w => total.annual_mwh*w/weightSum),
      ghi_kwh_m2_year:peakGHI,irr_png:null,irr_bounds:bounds,assumptions:{...ASSUMPTIONS}
    };
    return {meta,geo:{type:'FeatureCollection',features},mock:true};
  }

  function rasterFromMock(buildings, bounds) {
    // Transparent, per-roof preview raster (the real engine PNG may contain
    // within-roof variations; this preview only uses one value per mock roof).
    const canvas = document.createElement('canvas');
    const width = 1024, height = clamp(Math.round(width*(bounds[3]-bounds[1])/(bounds[2]-bounds[0]) / Math.cos(S.meta.lat*RAD)),512,1600);
    canvas.width=width; canvas.height=height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const point = p => [(p[0]-bounds[0])/(bounds[2]-bounds[0])*width,(bounds[3]-p[1])/(bounds[3]-bounds[1])*height];
    for (const b of buildings) {
      ctx.fillStyle='rgb(' + colorFor(b.p.yield_kwh_m2).slice(0,3).join(',') + ')';
      for (const poly of b.polygons) {
        ctx.beginPath();
        for (const ring of poly) ring.forEach((p,i) => {
          const [x,y]=point(p); if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
        });
        ctx.fill('evenodd');
      }
    }
    return canvas.toDataURL('image/png');
  }

  function normaliseData(meta, geo) {
    if (!meta || !Array.isArray(geo?.features)) throw new Error('Invalid city data');
    const assumptions = {...(meta.assumptions || {}),...ASSUMPTIONS};
    for (const k of Object.keys(ASSUMPTIONS)) assumptions[k] = nonneg(meta.assumptions?.[k],ASSUMPTIONS[k]);
    if (assumptions.home_kwh <= 0) assumptions.home_kwh = ASSUMPTIONS.home_kwh;
    const buildings = [], parts = [];
    let bbox = [Infinity,Infinity,-Infinity,-Infinity];
    const sums = {n_buildings:0,roof_area_m2:0,usable_area_m2:0,pv_kwp:0,annual_mwh:0,homes_powered:0,co2_t:0,capex_usd:0,avg_shade_loss:0,unshaded_mwh:0};
    let shadeArea = 0;
    geo.features.forEach((feature,index) => {
      const raw = feature?.properties || {};
      const geom = feature?.geometry;
      if (!geom || !['Polygon','MultiPolygon'].includes(geom.type)) return;
      const polygons = (geom.type==='Polygon' ? [geom.coordinates] : geom.coordinates)
        .filter(poly => Array.isArray(poly) && poly[0]?.length >= 3)
        .map(poly => poly.filter(ring => Array.isArray(ring) && ring.length>=3)
          .map(ring => {
            const points = ring.filter(p=>Array.isArray(p) && p.length>=2 && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map(p=>[+p[0],+p[1]]);
            if (points.length && (points[0][0]!==points.at(-1)[0] || points[0][1]!==points.at(-1)[1])) points.push(points[0].slice());
            return points;
          }).filter(ring=>ring.length>=4))
        .filter(poly=>poly.length>0);
      if (!polygons.length) return;
      const ring = polygons[0][0];
      const center = ring.slice(0,-1).reduce((acc,p) => [acc[0]+p[0],acc[1]+p[1]],[0,0]).map(n=>n/(ring.length-1));
      for (const poly of polygons) for (const p of poly[0]) {
        bbox[0] = Math.min(bbox[0],p[0]); bbox[1] = Math.min(bbox[1],p[1]);
        bbox[2] = Math.max(bbox[2],p[0]); bbox[3] = Math.max(bbox[3],p[1]);
      }
      const area = nonneg(raw.area_m2);
      const usable = nonneg(raw.usable_m2,area*assumptions.usable_frac);
      const yld = nonneg(raw.yield_kwh_m2);
      const kwp = nonneg(raw.pv_kwp,usable*assumptions.panel_eff);
      const pv = nonneg(raw.pv_kwh,yld*kwp*assumptions.perf_ratio);
      const capex = nonneg(raw.capex_usd,kwp*assumptions.capex_per_kwp);
      const loss = clamp(finite(raw.shade_loss),0,1);
      const p = {
        ...raw, id:raw.id ?? feature.id ?? index+1, h:nonneg(raw.h,12),
        area_m2:area,usable_m2:usable,yield_kwh_m2:yld,shade_loss:loss,
        pv_kwp:kwp,pv_kwh:pv,capex_usd:capex,
        payback_yr:nonneg(raw.payback_yr,pv>0 && assumptions.elec_price>0 ? capex/(pv*assumptions.elec_price) : Infinity),
        co2_t:nonneg(raw.co2_t,pv*assumptions.grid_co2_kg_kwh/1000),
        rank:nonneg(raw.rank,Infinity) || Infinity
      };
      // An index-based key tolerates repeated / numeric OSM identifiers.
      const b = {key:String(index),p,polygons,center,parts:[],outline:[]};
      buildings.push(b);
      polygons.forEach((polygon,part) => {
        const d={building:b,polygon,part};
        parts.push(d);b.parts.push(d);
        for (const r of polygon) b.outline.push({building:b,path:r.map(point=>[...point,p.h+1.2])});
      });
      sums.n_buildings++;
      sums.roof_area_m2+=area;
      sums.usable_area_m2+=usable;
      sums.pv_kwp+=kwp;
      sums.annual_mwh+=pv/1000;
      sums.co2_t+=p.co2_t;
      sums.capex_usd+=capex;
      shadeArea += loss*area;
      sums.unshaded_mwh+=loss<.999 ? pv/1000/(1-loss) : 0;
    });
    if (!buildings.length) throw new Error('No usable building polygons in this city');
    sums.homes_powered = sums.annual_mwh*1000/assumptions.home_kwh;
    sums.avg_shade_loss = sums.roof_area_m2 ? shadeArea/sums.roof_area_m2 : 0;
    // Engine-provided city aggregates are authoritative when supplied.
    const totals=Object.fromEntries(Object.entries(sums).map(([k,v])=>[k,nonneg(meta.totals?.[k],v)]));
    const validBounds=b=>Array.isArray(b)&&b.length===4&&b.every(x=>Number.isFinite(+x))&&+b[2]>+b[0]&&+b[3]>+b[1];
    bbox = validBounds(meta.bbox) ? meta.bbox.map(Number) : bbox;
    const center = Array.isArray(meta.center)&&meta.center.length>=2&&meta.center.every(x=>Number.isFinite(+x))
      ? meta.center.slice(0,2).map(Number) : [(bbox[0]+bbox[2])/2,(bbox[1]+bbox[3])/2];
    const values = buildings.map(b=>b.p.yield_kwh_m2);
    const min=Math.floor(values.reduce((a,v)=>Math.min(a,v),Infinity)/100)*100;
    const max=Math.max(min+300,Math.ceil(values.reduce((a,v)=>Math.max(a,v),0)/100)*100);
    const ranks=buildings.slice().sort((a,b)=>a.p.rank-b.p.rank || a.p.payback_yr-b.p.payback_yr || b.p.pv_kwh-a.p.pv_kwh);
    ranks.forEach((b,i)=>{b.displayRank=Number.isFinite(b.p.rank)?b.p.rank:i+1;});
    return {
      meta:{...meta,center,bbox,zoom:clamp(finite(meta.zoom,15.5),3,20),
        pitch:clamp(finite(meta.pitch,55),0,75),bearing:finite(meta.bearing,-20),
        lat:finite(meta.lat,center[1]),lon:finite(meta.lon,center[0]),
        tz_offset_h:clamp(finite(meta.tz_offset_h,0),-14,14),
        irr_bounds:validBounds(meta.irr_bounds)?meta.irr_bounds.map(Number):bbox,
        totals,assumptions,monthly_mwh:Array.from({length:12},(_,i)=>nonneg(meta.monthly_mwh?.[i]))},
      buildings,parts,ranks,range:[min,max]
    };
  }

  function cityOptions() {
    const select=$('city-select');
    const old=select.value;
    select.replaceChildren(...S.cities.map(city => {
      const option=document.createElement('option');
      option.value=city.id;
      option.textContent=city.name + (city.country ? ' · '+city.country : '');
      return option;
    }));
    if (S.cities.some(c=>c.id===S.city?.id)) select.value=S.city.id;
    else if (S.cities.some(c=>c.id===old)) select.value=old;
    select.disabled=false;
  }

  async function loadCity(city, options = {}) {
    if (!city) return false;
    const token=++S.cityToken;
    const isInitial=!!options.initial;
    const progress=message=>{set('splash-status',message.toUpperCase());options.onProgress?.(message);};
    const splash=$('splash');
    splash.classList.remove('done');
    progress('Downloading '+city.name+' rooftop data…');
    $('city-select').disabled=true;
    stopStory(false);
    pauseSun(false);
    let loaded;
    try {
      if (city.id === SAMPLE_CITIES[0].id) {
        loaded = mockCity();
      } else {
        const id=encodeURIComponent(city.id);
        const [meta,geo] = await Promise.all([
          getCityMeta(city.id),
          getJSON('../data/'+id+'_buildings.geojson',{signal:timeoutSignal(30000)})
        ]);
        loaded={meta,geo,mock:false};
      }
      // The renderer bundles download concurrently with the selected
      // city's metadata/geometry. Do not initialize WebGL before they settle.
      if(options.libraries)await options.libraries;
      if (token!==S.cityToken) return false;
      progress('Preparing 3D rooftop geometry…');
      const normal=normaliseData(loaded.meta,loaded.geo);
      Object.assign(S,normal);
      S.city=city; S.mock=loaded.mock;
      { const gl=document.getElementById('gauss-link'); if(gl) gl.href='gaussian/?city='+encodeURIComponent(city.id); }
      S.selected=new Set(); S.selectedOutlines=[]; S.inspected=null; S.hovered=null;
      S.raster=null; S.rasterURL=null; S.rasterView=false; S.rasterCamera=null;
      S.day=172; S.minute=480; S.paused=false;
      $('day-slider').value=S.day;
      $('time-slider').value=S.minute;
      if (loaded.mock) S.raster=rasterFromMock(S.buildings,S.meta.irr_bounds);
      else if (typeof S.meta.irr_png==='string' && S.meta.irr_png.trim()) {
        // The contract names a relative PNG under data/. Resolve it there.
        const name=S.meta.irr_png.trim().split('/').pop();
        if(/^[a-zA-Z0-9_-]+\.png$/i.test(name))S.rasterURL='../data/'+encodeURIComponent(name);
      }
      updateCityUI();
      updateSun(true);
      progress('Opening the interactive map…');
      if (!S.map) await initMap();
      else {
        resetCamera(false);
        drawLayers();
      }
      if (S.rasterURL) {
        const image=new Image();
        image.onload=()=>{
          if (token!==S.cityToken) return;
          S.raster=image;
          updateHeatmapUI();
          drawLayers();
        };
        image.onerror=()=>{
          if (token!==S.cityToken) return;
          S.raster=null;
          updateHeatmapUI('Raster not yet available');
        };
        image.src=S.rasterURL;
      }
      S.ready=true;
      $('city-select').disabled=false;
      splash.classList.add('done');
      return true;
    } catch(error) {
      if (token!==S.cityToken) return false;
      $('city-select').disabled=false;
      splash.classList.add('done');
      if (S.meta) {
        $('city-select').value=S.city.id;
        showNotice('City data is not ready yet. Showing the current city.');
      } else if (!isInitial) {
        showNotice('Unable to load city data.');
      }
      return false;
    }
  }

  // ---------------------------- Rendering ------------------------------
  function cameraPadding() {
    const w=window.innerWidth,h=window.innerHeight;
    const sidebar=document.querySelector('.sidebar');
    const right=document.querySelector('.right-alley');
    const dock=document.querySelector('.solar-dock');
    if (w<=820) return {left:8,right:8,top:110,bottom:Math.min(h*.36,260)};
    return {
      left:Math.round(sidebar.getBoundingClientRect().right + 8),
      right:getComputedStyle(right).display==='none' ? 12 : Math.round(w-right.getBoundingClientRect().left + 9),
      top:Math.min(160,Math.round(document.querySelector('.header').getBoundingClientRect().bottom + 50)),
      bottom:Math.min(h*.34,Math.round(h-dock.getBoundingClientRect().top+8))
    };
  }
  function homeZoom() {
    // Frame the district without expanding it into the dashboard panels on
    // laptop displays. Larger screens get a slightly closer home camera.
    const padding=cameraPadding();
    const width=Math.max(320,innerWidth-padding.left-padding.right);
    const height=Math.max(280,innerHeight-padding.top-padding.bottom);
    const scale=Math.min(width/800,height/550);
    const authored = S.meta.zoom+clamp(Math.log2(scale)*.55,-.35,.35);
    if(S.mock)return clamp(authored,3,20);
    const [west,south,east,north]=S.meta.bbox;
    const mercY=latitude=>(1-Math.log(Math.tan(Math.PI/4+clamp(latitude,-85.051,85.051)*RAD/2))/Math.PI)/2;
    const spanX=(east-west)/360,spanY=Math.abs(mercY(south)-mercY(north));
    const bearing=S.meta.bearing*RAD;
    const rotatedSpan=Math.abs(Math.cos(bearing))*spanX+Math.abs(Math.sin(bearing))*spanY;
    // Leave some room for perspective and the towers rising above their
    // footprint. The metadata zoom remains the upper bound.
    const fit=Math.log2(width*1.30/(512*Math.max(rotatedSpan,1e-8)));
    return clamp(Math.min(authored,fit),3,20);
  }
  function mapStyle() {
    return {
      version:8,
      sources:{
        satellite:{
          type:'raster',
          tiles:['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
          tileSize:256,maxzoom:19,
          attribution:'Imagery © Esri, Maxar, Earthstar Geographics'
        }
      },
      layers:[
        {id:'background',type:'background',paint:{'background-color':'#161e2a'}},
        {id:'satellite',type:'raster',source:'satellite',paint:{
          'raster-brightness-min':.06,'raster-brightness-max':.60,
          'raster-saturation':-.68,'raster-contrast':.03,'raster-fade-duration':180
        }}
      ]
    };
  }

  async function initMap() {
    if (!window.maplibregl || !window.deck) {
      showMapError('Unable to load the 3D map libraries. Check the network or local vendor files.');
      return;
    }
    try {
      const {meta}=S;
      S.map=new maplibregl.Map({
        container:'map',style:mapStyle(),center:meta.center,zoom:homeZoom(),
        pitch:meta.pitch,bearing:meta.bearing,padding:cameraPadding(),
        maxPitch:75,minZoom:2,maxZoom:21,attributionControl:false,
        dragRotate:true,pitchWithRotate:true,hash:false,antialias:true,
        renderWorldCopies:false
      });
      // Raster network failures should not break the building model.
      S.map.on('error',e=>{
        if (e?.error?.message && /WebGL|context lost/i.test(e.error.message)) {
          showMapError('The browser lost its graphics context. Reload to restore the map.');
        }
      });
      S.map.on('rotate',updateCompass);
      S.map.on('movestart',hideTooltip);
      S.map.on('mouseout',hideTooltip);
      S.map.on('load',()=>{updateCompass();});
      // Add the overlaid deck renderer immediately. It uses a separate depth
      // buffer, so the translucent shadow-receiving ground and roofs are not
      // affected by the satellite's raster draw order.
      createLighting();
      S.overlay=new deck.MapboxOverlay({
        interleaved:false,
        effects:[S.lighting],
        layers:makeLayers(),
        useDevicePixels:Math.min(1.5,Math.max(1,window.devicePixelRatio || 1)),
        onError:error=>showMapError(error?.message||'The 3D renderer could not initialize.')
      });
      S.map.addControl(S.overlay);
      updateCompass();
      S.map.triggerRepaint();
    } catch (error) {
      showMapError(error?.message || 'WebGL could not initialize.');
    }
  }

  function showMapError(message) {
    $('map-error').hidden=false;
    set('map-error-message',message);
  }

  function createLighting() {
    const pos=solarPosition(S.day,S.minute,S.meta.lat,S.meta.lon,S.meta.tz_offset_h);
    const stamp=timestamp(S.day,S.minute,S.meta.tz_offset_h);
    S.ambient=new deck.AmbientLight({color:[218,230,255],intensity:1.05});
    S.sun=new deck._SunLight({timestamp:stamp,color:[255,234,198],intensity:1.3,_shadow:true});
    S.sun.direction=sunVector(pos);
    S.lighting=new deck.LightingEffect({ambientLight:S.ambient,sunLight:S.sun});
    S.lighting.shadowColor=[.015,.022,.044,.80];
    // Ground receives high-contrast shadows; use a softer shadow on vertical
    // walls to avoid excessive contrast and visible shadow-map aliasing.
    const shaderProps=S.lighting.getShaderModuleProps.bind(S.lighting);
    const preRender=S.lighting.preRender.bind(S.lighting);
    let pickingPass=false;
    // deck.gl 9.4 installs the shadow shader globally. Picking must bind its
    // dummy texture, too, otherwise the offscreen ID pass has an unbound
    // sampler and returns no roof. Don't apply lighting or shadows to IDs.
    S.lighting.useInPicking=true;
    S.lighting.preRender=opts=>{
      pickingPass=!!opts.isPicking || String(opts.pass||'').startsWith('picking');
      if(!pickingPass)return preRender(opts);
    };
    S.lighting.getShaderModuleProps=(layer,props)=>{
      const result=shaderProps(layer,props);
      if(pickingPass&&result.shadow) {
        result.shadow={...result.shadow,shadowEnabled:false};
        return result;
      }
      if (result.shadow && layer.id !== 'solar-shadow-ground') {
        result.shadow.shadowColor=[.023,.034,.062,S.lighting.shadowColor[3]*.52];
      }
      return result;
    };
    applySunLighting(pos,stamp);
  }

  function makeLayers() {
    if (!window.deck || !S.meta) return [];
    const [w,s,e,n]=S.meta.bbox;
    const dx=(e-w)*.40,dy=(n-s)*.40;
    const groundPolygon=[[w-dx,s-dy],[e+dx,s-dy],[e+dx,n+dy],[w-dx,n+dy],[w-dx,s-dy]];
    // Cast/receive shadows in a dedicated transparent polygon over the
    // satellite imagery; the shadow shader increases alpha in shaded pixels.
    const layers=[
      new deck.SolidPolygonLayer({
        id:'solar-shadow-ground',data:[{polygon:groundPolygon}],getPolygon:d=>d.polygon,
        getFillColor:[26,31,43,33],extruded:false,material:false,shadowEnabled:true,
        pickable:false
      })
    ];
    if ($('heatmap-toggle').checked && S.raster) {
      layers.push(new deck.BitmapLayer({
        id:'roof-irradiance-raster', image:S.raster,bounds:S.meta.irr_bounds,
        opacity:S.rasterView?.96:.82,pickable:false,shadowEnabled:false
      }));
    }
    const inspected=S.inspected?.key;
    layers.push(new deck.PolygonLayer({
      id:'solar-building-extrusions', data:S.parts,
      getPolygon:d=>d.polygon,extruded:!S.rasterView,filled:true,stroked:S.rasterView,wireframe:false,
      getLineColor:d=>S.selected.has(d.building.key)?[116,255,218,235]:[24,20,41,95],
      getLineWidth:d=>S.selected.has(d.building.key)?1.65:.75,
      lineWidthUnits:'pixels',lineWidthMinPixels:.5,
      getElevation:d=>S.rasterView?0:d.building.p.h,
      getFillColor:d=>S.rasterView?(S.selected.has(d.building.key)?[70,231,185,78]:[0,0,0,0]):
        S.selected.has(d.building.key) ? SELECT_COLOR : colorFor(d.building.p.yield_kwh_m2),
      material:{ambient:.66,diffuse:.57,shininess:38,specularColor:[19,21,26]},
      shadowEnabled:!S.rasterView,pickable:true,autoHighlight:true,
      highlightColor:[255,234,178,90],
      updateTriggers:{getFillColor:[S.planVersion,S.range,S.rasterView],getLineColor:[S.planVersion],getLineWidth:[S.planVersion],getElevation:[S.rasterView]},
      onHover:info=>onRoofHover(info),
      onClick:info=>{
        if (!info.object) return false;
        inspectRoof(info.object.building,false);
        return true;
      }
    }));
    if (S.selectedOutlines.length && !S.rasterView) {
      layers.push(new deck.PathLayer({
        id:'community-roof-lines',data:S.selectedOutlines,getPath:d=>d.path,
        getColor:[170,255,225,235],getWidth:1.25,widthUnits:'pixels',
        widthMinPixels:1,capRounded:true,jointRounded:true,shadowEnabled:false,pickable:false
      }));
    }
    const focused=S.inspected || S.hovered;
    if (focused) {
      layers.push(new deck.PathLayer({
        id:'focused-roof-outline',data:focused.outline,getPath:d=>S.rasterView?d.path.map(p=>[p[0],p[1],.5]):d.path,
        updateTriggers:{getPath:[S.rasterView]},
        getColor:inspected?[255,239,178,255]:[255,250,225,235],
        getWidth:2.15,widthUnits:'pixels',widthMinPixels:1.5,capRounded:true,
        jointRounded:true,shadowEnabled:false,pickable:false
      }));
    }
    return layers;
  }

  function drawLayers() {
    if (!S.overlay) return;
    S.layers=makeLayers();
    S.overlay.setProps({layers:S.layers});
    S.map?.triggerRepaint();
  }

  function resetCamera(animate=true) {
    if (!S.map || !S.meta) return;
    const meta=S.meta;
    const opts={center:meta.center,zoom:homeZoom(),pitch:meta.pitch,bearing:meta.bearing,padding:cameraPadding()};
    if (animate) S.map.flyTo({...opts,duration:1500,essential:true});
    else S.map.jumpTo(opts);
  }

  function updateCompass() {
    if (S.map) $('compass-needle').style.transform='rotate('+(-S.map.getBearing())+'deg)';
  }

  function focusRoof(b, duration=1550) {
    if (!b || !S.map) return;
    const padding=cameraPadding();
    const pitch=S.rasterView?0:53;
    let zoom=clamp(Math.max(S.meta.zoom+1.8,17.35),15.8,18.3),offsetY=0;
    if(!S.rasterView && b.p.h>5) {
      // A skyscraper's rooftop can otherwise leave the viewport during a close
      // fly-to. Estimate its projected height, cap the zoom, and move the base
      // slightly below the visible center so the whole tower remains framed.
      const availableHeight=Math.max(250,innerHeight-padding.top-padding.bottom);
      const worldMeters=40075016.686*Math.cos(b.center[1]*RAD);
      const projectedMeters=Math.max(1,b.p.h*Math.sin(pitch*RAD));
      const maxZoom=Math.log2(availableHeight*.47*worldMeters/(512*projectedMeters*1.17));
      zoom=clamp(Math.min(zoom,maxZoom),Math.min(homeZoom()+.25,zoom),18.3);
      const projectedPixels=512*2**zoom*projectedMeters/worldMeters;
      offsetY=clamp(projectedPixels*.34,0,90);
    }
    S.map.flyTo({center:b.center,zoom,pitch,bearing:S.map.getBearing(),padding,offset:[0,offsetY],duration,essential:true});
  }

  // ----------------------------- City UI -------------------------------
  function updateCityUI() {
    const {meta,buildings,range,city}=S, t=meta.totals;
    $('city-select').value=city.id;
    const badge=$('data-status');
    badge.className='status-badge '+(S.mock?'mock':'real');
    badge.textContent=S.mock?'DEMO DATA':'2025 DATA';
    badge.title=S.mock?'Synthetic building and energy data for visualization only.':
      'Engine-provided 2025 weather and shadow-aware energy data.'+
      (meta.engine?.gpu?' GPU: '+meta.engine.gpu+'.':'')+
      (meta.engine?.ray_samples?' '+compact(meta.engine.ray_samples,2)+' ray samples.':'');
    set('map-title',meta.name||city.name);
    set('country-label',city.country || 'Urban solar district');
    set('roof-count',fmt(t.n_buildings)+' rooftops');
    set('map-roofs',fmt(buildings.length)+' modeled roofs');
    const engine=meta.engine;
    const specs=!S.mock&&engine?[engine.res_m?fmt(engine.res_m,0)+' m DSM':null,engine.hours?fmt(engine.hours)+' h weather':null].filter(Boolean):[];
    $('engine-sep').hidden=specs.length===0;
    $('engine-label').hidden=specs.length===0;
    set('engine-label',specs.join(' · '));
    set('map-data-mode',S.mock?'SYNTHETIC DEMO':'SHADING-AWARE SOLAR');
    set('sun-mode-label','LIVE 3D SHADOWS');
    set('weather-note',S.mock?'Synthetic city preview':'2025 Open-Meteo weather');
    const gwh=t.annual_mwh>=1000;
    set('energy-unit',gwh?'GWh/yr':'MWh/yr');
    countTo('energy-value',gwh?t.annual_mwh/1000:t.annual_mwh,n=>fmt(n,gwh?2:t.annual_mwh<100?1:0));
    countTo('homes-value',t.homes_powered,n=>fmt(n));
    countTo('co2-value',t.co2_t,n=>compact(n,1));
    countTo('capacity-value',t.pv_kwp/1000,n=>fmt(n,1));
    countTo('shade-value',clamp(t.avg_shade_loss,0,1)*100,n=>fmt(n,1));
    $('shade-meter').style.width=clamp(t.avg_shade_loss*100,0,100)+'%';
    $('shade-value').closest('.metric').title='Annual generation without shading: '+energy(t.unshaded_mwh)+
      '. Estimated generation lost to neighboring shadows: '+energy(Math.max(0,t.unshaded_mwh-t.annual_mwh))+'.';
    const a=meta.assumptions;
    set('assumption-label',fmt(a.panel_eff*100)+'% panel efficiency · '+fmt(a.usable_frac*100)+'% eligible roof · '+fmt(a.perf_ratio*100)+'% performance ratio');
    $('assumption-label').title='Panel efficiency '+fmt(a.panel_eff*100,1)+'%; usable area '+fmt(a.usable_frac*100,1)+'%; performance ratio '+fmt(a.perf_ratio*100,1)+'%; capex '+currency(a.capex_per_kwp)+'/kWp; electricity $'+fmt(a.elec_price,2)+'/kWh; grid CO₂ '+fmt(a.grid_co2_kg_kwh,2)+' kg/kWh; household '+fmt(a.home_kwh)+' kWh/yr.';
    const ticks=[];
    for (let i=0;i<4;i++) ticks.push('<span>'+fmt(Math.round((range[0]+(range[1]-range[0])*i/3)/10)*10)+'</span>');
    $('legend-ticks').innerHTML=ticks.join('');
    renderChart();
    renderRanks();
    $('detail-card').hidden=true;
    $('leaderboard').hidden=false;
    updateHeatmapUI();
    const capex=meta.totals.capex_usd || buildings.reduce((sum,b)=>sum+b.p.capex_usd,0);
    const slider=$('budget');
    slider.max=Math.ceil(capex);
    slider.step=1;
    // The initial modest investment makes the community planner legible on
    // launch while leaving most of the city in the solar potential color ramp.
    const first=S.ranks.find(b=>b.p.capex_usd>0 && Number.isFinite(b.p.payback_yr));
    slider.value=Math.min(capex,Math.ceil(Math.max(capex*.055,first?.p.capex_usd||0)));
    set('budget-max',currency(capex));
    updatePlan(false);
  }

  function countTo(id, target, format, duration=700) {
    const elt=$(id);
    const prior=S.countups.get(id);
    if (prior?.frame) cancelAnimationFrame(prior.frame);
    const from=prior?.value??0;
    const obj={value:from,frame:0};
    S.countups.set(id,obj);
    const start=performance.now();
    const tick=now=>{
      const progress=clamp((now-start)/duration,0,1);
      obj.value=from+(target-from)*(1-Math.pow(1-progress,3));
      elt.textContent=format(obj.value);
      if (progress<1) obj.frame=requestAnimationFrame(tick);
      else {obj.value=target;elt.textContent=format(target);obj.frame=0;}
    };
    obj.frame=requestAnimationFrame(tick);
  }

  function renderChart() {
    if (!S.meta) return;
    const monthly=S.meta.monthly_mwh;
    const max=Math.max(...monthly,1);
    const best=monthly.indexOf(Math.max(...monthly));
    const selectedMonth=new Date(DATE_START+(S.day-1)*DAY_MS).getUTCMonth();
    const gridTop=8, baseline=67, chartH=baseline-gridTop, left=29, right=300;
    const cell=(right-left)/12;
    let html='<defs><linearGradient id="chartGold" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#a76b41"/><stop offset="1" stop-color="#ffd37f"/></linearGradient><linearGradient id="chartPeak" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#e5a14e"/><stop offset="1" stop-color="#ffe9ad"/></linearGradient></defs>';
    [0,.5,1].forEach(f=>{
      const y=baseline-f*chartH;
      html+='<line x1="'+left+'" x2="'+right+'" y1="'+y+'" y2="'+y+'" stroke="#b5c5d1" stroke-opacity=".14" stroke-dasharray="2 3"/><text x="0" y="'+(y+3)+'" text-anchor="start">'+compact(max*f,0)+'</text>';
    });
    monthly.forEach((v,i)=>{
      const x=left+i*cell+3.5, w=cell-7, h=Math.max(v>0?2:0,v/max*chartH), y=baseline-h;
      if (i===selectedMonth) {
        html+='<rect x="'+(x-2.5)+'" y="2" width="'+(w+5)+'" height="71" rx="4" fill="#ffffff" fill-opacity=".04" stroke="#e8c580" stroke-opacity=".34" stroke-dasharray="2 2"/>';
      }
      html+='<rect class="bar" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="3" fill="url(#'+(i===best?'chartPeak':'chartGold')+')" opacity="'+(i===best||i===selectedMonth?1:.78)+'"><title>'+MONTHS[i]+': '+fmt(v,1)+' MWh</title></rect>';
      html+='<text x="'+(x+w/2)+'" y="83" text-anchor="middle" '+(i===selectedMonth?'style="fill:#f6d69a;font-weight:700"':'')+'>'+MONTHS[i]+'</text>';
    });
    $('monthly-chart').innerHTML=html;
    $('monthly-chart').setAttribute('aria-label',monthly.map((v,i)=>MONTHS[i]+' '+fmt(v,1)+' MWh').join(', '));
    set('best-month','Peak · '+MONTHS[best]);
  }

  function roofName(b) {
    if (b.p.name && typeof b.p.name==='string') return b.p.name;
    const id=String(b.p.id);
    return 'Roof '+(id.length>12?'…'+id.slice(-9):id);
  }

  function renderRanks() {
    const list=$('rank-list');
    list.replaceChildren();
    S.ranks.slice(0,10).forEach((b,i)=>{
      const button=document.createElement('button');
      button.type='button';
      button.className='rank-row'+(S.inspected===b?' active':'');
      button.dataset.key=b.key;
      button.title=roofName(b)+' · '+energy(b.p.pv_kwh/1000)+' per year';
      button.innerHTML='<span class="rank-number">'+(i+1)+'</span><span class="rank-name"><strong>'+esc(roofName(b))+'</strong><small>'+esc(energy(b.p.pv_kwh/1000))+' / yr</small></span><span class="rank-payback">'+(Number.isFinite(b.p.payback_yr)?fmt(b.p.payback_yr,1)+' yr':'—')+'</span>';
      button.addEventListener('click',()=>{stopStory(false);inspectRoof(b,true);});
      list.append(button);
    });
  }

  function updateHeatmapUI(message) {
    const toggle=$('heatmap-toggle');
    const available=!!S.raster;
    toggle.disabled=!available;
    const preview=$('raster-view');
    preview.disabled=!available;
    preview.setAttribute('aria-pressed',String(S.rasterView));
    preview.querySelector('span').textContent=S.rasterView?'Return to 3D twin':'Inspect raster';
    set('heatmap-note',message || (S.rasterView?'Annual irradiance · top-down preview':available?(S.mock?'Synthetic roof raster':'Engine irradiance raster · ground level'):(S.rasterURL?'Loading irradiance raster…':'No raster for this city')));
  }

  function setRasterView(active, animate=true) {
    if(active===S.rasterView || (active&&!S.raster))return;
    if(active) {
      stopStory(false);
      pauseSun(false);
      S.rasterCamera=S.map?{center:S.map.getCenter().toArray(),zoom:S.map.getZoom(),pitch:S.map.getPitch(),bearing:S.map.getBearing()}:null;
      S.rasterView=true;
      $('heatmap-toggle').checked=true;
      const opts={center:S.meta.center,zoom:homeZoom(),pitch:0,bearing:0,padding:cameraPadding()};
      if(animate)S.map?.easeTo({...opts,duration:700,essential:true});else S.map?.jumpTo(opts);
    } else {
      S.rasterView=false;
      const opts=S.rasterCamera?{...S.rasterCamera,padding:cameraPadding()}:{center:S.meta.center,zoom:homeZoom(),pitch:S.meta.pitch,bearing:S.meta.bearing,padding:cameraPadding()};
      S.rasterCamera=null;
      if(animate)S.map?.easeTo({...opts,duration:700,essential:true});else S.map?.jumpTo(opts);
    }
    set('map-data-mode',S.rasterView?'ANNUAL IRRADIANCE RASTER':S.mock?'SYNTHETIC DEMO':'SHADING-AWARE SOLAR');
    set('sun-mode-label',S.rasterView?'ANNUAL RASTER PREVIEW':'LIVE 3D SHADOWS');
    updateHeatmapUI();drawLayers();
  }

  function updatePlan(redraw=true) {
    if (!S.meta) return;
    const slider=$('budget'), budget=nonneg(+slider.value);
    S.budget=budget;
    styleSlider(slider);
    set('budget-label',currency(budget));
    const selected=new Set(), selectedOutlines=[];
    let spent=0,pv=0,co2=0,paybackTotal=0,paybackN=0;
    if (budget>0) {
      // Rank is authoritative. Skip an unaffordable building and keep scanning
      // for the next affordable roof; no fractional rooftop installations.
      for (const b of S.ranks) {
        const p=b.p;
        if (p.capex_usd<=0 || p.pv_kwh<=0 || !Number.isFinite(p.capex_usd)) continue;
        if (spent+p.capex_usd<=budget+1e-7) {
          selected.add(b.key);
          selectedOutlines.push(...b.outline);
          spent+=p.capex_usd;
          pv+=p.pv_kwh;
          co2+=p.co2_t;
          if(Number.isFinite(p.payback_yr)){paybackTotal+=p.payback_yr;paybackN++;}
        }
      }
    }
    S.selected=selected;S.selectedOutlines=selectedOutlines;S.spent=spent;S.planVersion++;
    S.selectedTotals={pv_kwh:pv,homes:pv/S.meta.assumptions.home_kwh,co2_t:co2,payback:paybackN?paybackTotal/paybackN:0,count:selected.size};
    set('selected-count',fmt(selected.size)+' roof'+(selected.size===1?'':'s')+' selected');
    set('spent-label',currency(spent)+' allocated');
    set('plan-energy',energy(pv/1000));
    set('plan-homes',fmt(S.selectedTotals.homes));
    set('plan-co2',compact(co2,1)+' t');
    set('plan-payback',paybackN?fmt(S.selectedTotals.payback,1)+' yr':'—');
    if (S.inspected) populateInspector(S.inspected);
    if (redraw) drawLayers();
  }

  function styleSlider(slider) {
    const pct=(+slider.value-+slider.min)/Math.max(1,+slider.max-+slider.min)*100;
    slider.style.setProperty('--pct',clamp(pct,0,100)+'%');
  }

  function onRoofHover(info) {
    if (S.story || !info.object) {
      if (S.hovered) {S.hovered=null;drawLayers();}
      hideTooltip();
      if (S.map) S.map.getCanvas().style.cursor='';
      return;
    }
    const b=info.object.building, p=b.p;
    if (S.hovered!==b) {
      S.hovered=b;
      // Auto-highlight handles hover; only update the extra outline on a new roof.
      if (!S.inspected) drawLayers();
    }
    if (S.map) S.map.getCanvas().style.cursor='pointer';
    const tooltip=$('tooltip');
    tooltip.innerHTML='<div class="tooltip-title">'+esc(roofName(b))+'<span>#'+fmt(b.displayRank)+' ROI</span></div>'+
      '<div class="tooltip-grid"><span>Height · roof area</span><strong>'+fmt(p.h)+' m · '+fmt(p.area_m2)+' m²</strong>'+
      '<span>Solar irradiance</span><strong>'+fmt(p.yield_kwh_m2)+' kWh/m²</strong>'+
      '<span>Annual energy</span><strong>'+esc(energy(p.pv_kwh/1000))+'</strong>'+
      '<span>PV capacity</span><strong>'+fmt(p.pv_kwp,1)+' kWp</strong>'+
      '<span>Shading loss</span><strong>'+fmt(p.shade_loss*100,1)+'%</strong>'+
      '<span>Payback · CO₂ avoided</span><strong>'+(Number.isFinite(p.payback_yr)?fmt(p.payback_yr,1)+' yr':'—')+' · '+fmt(p.co2_t,1)+' t</strong></div>'+
      '<div class="tooltip-meter"><i style="width:'+clamp(p.shade_loss*100,0,100)+'%"></i></div>'+
      '<div class="tooltip-foot">'+icon('crosshair')+' Click to inspect rooftop</div>';
    tooltip.hidden=false;
    const bounds=tooltip.getBoundingClientRect();
    tooltip.style.left=clamp(info.x+16,8,innerWidth-bounds.width-10)+'px';
    tooltip.style.top=clamp(info.y+14,8,innerHeight-bounds.height-10)+'px';
  }

  function hideTooltip() { $('tooltip').hidden=true; }

  function populateInspector(b) {
    const p=b.p;
    set('detail-title',roofName(b));
    set('detail-rank','Rank #'+fmt(b.displayRank)+' · '+(S.selected.has(b.key)?'In community plan':'Rooftop solar assessment'));
    set('detail-yield',fmt(p.yield_kwh_m2));
    set('detail-shade',fmt(p.shade_loss*100,1)+'%');
    $('detail-shade-meter').style.width=clamp(p.shade_loss*100,0,100)+'%';
    const metrics=[
      ['Building height',fmt(p.h)+' m'],
      ['Roof area',fmt(p.area_m2)+' m²'],
      ['Usable roof',fmt(p.usable_m2)+' m²'],
      ['Peak system',fmt(p.pv_kwp,1)+' kWp'],
      ['Annual energy',energy(p.pv_kwh/1000)],
      ['CO₂ avoided',fmt(p.co2_t,1)+' t/yr'],
      ['Investment',currency(p.capex_usd)],
      ['Payback',Number.isFinite(p.payback_yr)?fmt(p.payback_yr,1)+' yr':'—']
    ];
    $('detail-metrics').innerHTML=metrics.map(([k,v])=>'<div><span>'+esc(k)+'</span><strong>'+esc(v)+'</strong></div>').join('');
  }

  function inspectRoof(b,fly=false) {
    if (!b) return;
    S.inspected=b;
    hideTooltip();
    populateInspector(b);
    $('leaderboard').hidden=true;
    $('detail-card').hidden=false;
    if(mobileLayout.matches&&!S.story){setMobileDrawer('tools');$('detail-card').scrollIntoView({block:'nearest'});}
    drawLayers();
    if (fly) focusRoof(b);
  }

  function closeInspector() {
    S.inspected=null;S.hovered=null;
    $('detail-card').hidden=true;
    $('leaderboard').hidden=false;
    renderRanks();
    drawLayers();
  }

  // ------------------------- Solar geometry ----------------------------
  // NOAA fractional-year equation of time and declination approximation.
  // The engine supplies a FIXED UTC offset, so times are standard local time,
  // not automatically adjusted for daylight saving. Azimuth is from true north.
  function solarPosition(day, minute, lat, lon, tz) {
    const hour=minute/60;
    const gamma=2*Math.PI/365*(day-1+(hour-12)/24);
    const eq=229.18*(.000075+.001868*Math.cos(gamma)-.032077*Math.sin(gamma)-.014615*Math.cos(2*gamma)-.040849*Math.sin(2*gamma));
    const decl=.006918-.399912*Math.cos(gamma)+.070257*Math.sin(gamma)-.006758*Math.cos(2*gamma)+.000907*Math.sin(2*gamma)-.002697*Math.cos(3*gamma)+.00148*Math.sin(3*gamma);
    const solarMinutes=((minute+eq+4*lon-60*tz)%1440+1440)%1440;
    const ha=(solarMinutes/4-180)*RAD;
    const phi=lat*RAD;
    const cosZen=clamp(Math.sin(phi)*Math.sin(decl)+Math.cos(phi)*Math.cos(decl)*Math.cos(ha),-1,1);
    const elev=90-Math.acos(cosZen)/RAD;
    const az=((Math.atan2(Math.sin(ha),Math.cos(ha)*Math.sin(phi)-Math.tan(decl)*Math.cos(phi))/RAD+180)%360+360)%360;
    return {elevation:elev,azimuth:az,declination:decl,equation:eq};
  }

  function daylight(day,lat,lon,tz) {
    const {declination:decl,equation:eq}=solarPosition(day,720,lat,lon,tz);
    const phi=lat*RAD;
    const cosH=(Math.cos(90.833*RAD)-Math.sin(phi)*Math.sin(decl))/Math.max(1e-9,Math.cos(phi)*Math.cos(decl));
    const noon=720-4*lon-eq+60*tz;
    if(cosH>=1)return {rise:0,set:0,polar:'night'};
    if(cosH<=-1)return {rise:0,set:1440,polar:'day'};
    const delta=4*Math.acos(clamp(cosH,-1,1))/RAD;
    return {rise:clamp(noon-delta,0,1440),set:clamp(noon+delta,0,1440),polar:null};
  }

  function formatTime(minute) {
    const m=clamp(Math.round(minute),0,1440);
    return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  }

  function timestamp(day,minute,tz) {return DATE_START+(day-1)*DAY_MS+(minute-tz*60)*60000;}
  function sunVector(pos) {
    const elev=pos.elevation*RAD,az=pos.azimuth*RAD;
    return [-Math.sin(az)*Math.cos(elev),-Math.cos(az)*Math.cos(elev),-Math.sin(elev)];
  }

  function applySunLighting(pos,stamp) {
    if(!S.sun||!S.ambient||!S.lighting)return;
    const day=pos.elevation>0;
    const strength=clamp(pos.elevation/28,0,1);
    S.sun.timestamp=stamp;
    S.sun.direction=sunVector(pos);
    S.sun.color=[255,Math.round(199+36*strength),Math.round(153+55*strength)];
    S.sun.intensity=day?1.02+.15*strength:0;
    S.ambient.intensity=day?.96:.75;
    S.ambient.color=day?[225,235,255]:[169,191,244];
    S.lighting.shadowColor=[.012,.019,.035,day?.82:0];
    // Effect objects are intentionally reused; force a redraw after mutating
    // their light properties so every slider tick updates the shadow pass.
    S.overlay?.setProps({effects:[S.lighting]});
    S.overlay?._deck?.redraw('solar simulation');
    S.map?.triggerRepaint();
  }

  function updateSun(updateDate=false) {
    if(!S.meta)return;
    const m=S.meta;
    const pos=solarPosition(S.day,S.minute,m.lat,m.lon,m.tz_offset_h);
    const hours=daylight(S.day,m.lat,m.lon,m.tz_offset_h);
    $('day-slider').value=S.day;
    $('time-slider').value=Math.round(S.minute/5)*5;
    styleSlider($('day-slider'));styleSlider($('time-slider'));
    const date=new Date(DATE_START+(S.day-1)*DAY_MS);
    set('date-label',MONTHS[date.getUTCMonth()]+' '+date.getUTCDate()+', '+YEAR);
    set('time-label',formatTime(S.minute));
    set('sun-elevation',fmt(pos.elevation,1)+'°');
    set('sun-azimuth',fmt(pos.azimuth,1)+'°');
    set('sunrise-label',hours.polar==='night'?'Polar night':hours.polar==='day'?'24-hour daylight':'Sunrise '+formatTime(hours.rise)+' · Sunset '+formatTime(hours.set));
    set('sun-condition',pos.elevation<-6?'Night':pos.elevation<=0?'Twilight':pos.elevation<12?'Low sun · long shadows':'Sun above horizon');
    $('daylight-band').style.left=(hours.rise/1440*100)+'%';
    $('daylight-band').style.width=((hours.set-hours.rise)/1440*100)+'%';
    const offset=m.tz_offset_h;
    $('time-label').title='Fixed local standard time (UTC'+(offset>=0?'+':'')+offset+')';
    applySunLighting(pos,timestamp(S.day,S.minute,m.tz_offset_h));
    if(updateDate)renderChart();
  }

  function playButton() {
    const btn=$('play-btn');
    btn.setAttribute('aria-pressed',String(S.playing));
    btn.innerHTML=icon(S.playing?'pause':'play')+'<span>'+(S.playing?'Pause day':S.paused?'Resume day':'Play day')+'</span><kbd>␣</kbd>';
  }

  function pauseSun(keepPaused=true) {
    if(S.playFrame)cancelAnimationFrame(S.playFrame);
    S.playFrame=0;
    if(keepPaused&&S.playing)S.paused=true;
    else if(!keepPaused)S.paused=false;
    S.playing=false;playButton();
  }

  function startSun(restart=false,duration=14500) {
    if (!S.meta || S.playing) return;
    if(S.rasterView)setRasterView(false);
    const hours=daylight(S.day,S.meta.lat,S.meta.lon,S.meta.tz_offset_h);
    if(hours.polar==='night') {showNotice('The sun stays below the horizon on this date.');return;}
    if(restart||!S.paused||S.minute<hours.rise||S.minute>=hours.set)S.minute=hours.rise;
    const beginMinute=S.minute;
    const delta=hours.set-beginMinute;
    if(delta<=0)return;
    const runTime=Math.max(1500,duration*delta/Math.max(1,hours.set-hours.rise));
    S.playing=true;S.paused=false;playButton();updateSun();
    const start=performance.now();
    let lastRender=0;
    const tick=now=>{
      if(!S.playing)return;
      const f=clamp((now-start)/runTime,0,1);
      if(now-lastRender>75||f>=1) {
        S.minute=beginMinute+f*delta;
        updateSun();
        lastRender=now;
      }
      if(f<1)S.playFrame=requestAnimationFrame(tick);
      else pauseSun(false);
    };
    S.playFrame=requestAnimationFrame(tick);
  }

  function toggleSun() {
    if(S.playing)pauseSun(true);
    else startSun(false);
  }

  // -------------------------- Pitch story ------------------------------
  function storyStage(text,progress) {
    $('story-banner').hidden=false;
    set('story-caption',text);
    $('story-banner').querySelector('.story-progress').style.width=progress+'%';
  }

  function later(fn,ms) {
    const id=setTimeout(()=>{if(S.story)fn();},ms);
    S.storyTimeouts.push(id);
  }

  function startStory() {
    if(!S.meta||!S.map)return;
    stopStory(false);
    pauseSun(false);
    if(S.rasterView)setRasterView(false,false);
    closeInspector();
    S.story={started:Date.now()};
    $('story-btn').innerHTML=icon('pause')+'<span>End story</span>';
    $('story-btn').classList.add('active');
    S.day=172;S.minute=480;updateSun(true);
    storyStage('Every rooftop holds an energy opportunity',8);
    S.map.flyTo({center:S.meta.center,zoom:homeZoom(),pitch:58,bearing:S.meta.bearing-15,padding:cameraPadding(),duration:1800,essential:true});
    later(()=>{
      storyStage('A city-scale digital twin, illuminated by real sunlight',30);
      S.map.easeTo({bearing:S.meta.bearing+48,pitch:61,zoom:homeZoom()+.12,duration:4200,essential:true});
    },1900);
    later(()=>{
      const b=S.ranks[0];
      if (b) {
        storyStage('The highest-return rooftop, up close',55);
        inspectRoof(b,true);
      }
    },6500);
    later(()=>{
      storyStage('Follow the sun. Watch the shadows move.',77);
      startSun(true,10000);
      S.map.easeTo({bearing:S.map.getBearing()+28,duration:9000,essential:true});
    },8650);
    later(()=>{
      pauseSun(false);
      closeInspector();
      resetCamera(true);
      storyStage('Turn rooftop potential into community solar',100);
      const slider=$('budget');
      slider.value=Math.max(+slider.value,Math.round(+slider.max*.12));
      updatePlan();
    },19000);
    later(()=>stopStory(false),22500);
  }

  function stopStory(stopCamera=true) {
    if(S.story) {
      pauseSun(false);
      if(stopCamera)S.map?.stop();
    }
    S.story=null;
    S.storyTimeouts.forEach(clearTimeout);S.storyTimeouts=[];
    $('story-banner').hidden=true;
    $('story-btn').classList.remove('active');
    $('story-btn').innerHTML=icon('story')+'<span>Story mode</span>'+icon('arrow');
  }

  let noticeTimer=0;
  function showNotice(message) {
    if(S.story)return;
    $('story-banner').hidden=false;
    set('story-caption',message);
    $('story-banner').querySelector('.story-progress').style.width='0%';
    clearTimeout(noticeTimer);
    noticeTimer=setTimeout(()=>{if(!S.story)$('story-banner').hidden=true;},3800);
  }

  // On small screens the map stays full-screen, with a compact KPI drawer.
  const mobileLayout=matchMedia('(max-width:820px)');
  function setMobileDrawer(mode) {
    const app=$('app');
    app.classList.toggle('city-drawer-expanded',mode==='city');
    app.classList.toggle('tools-drawer-expanded',mode==='tools');
    $('city-sheet-toggle').setAttribute('aria-expanded',String(mode==='city'));
    $('tools-sheet-toggle').setAttribute('aria-expanded',String(mode==='tools'));
    if(mode==='tools')$('city-tools').scrollTop=0;
    if(mode==='city')$('city-sidebar').scrollTop=0;
  }
  function setupMobileDrawers() {
    const dock=document.querySelector('.solar-dock');
    const anchor=document.createComment('Desktop solar controls');
    dock.before(anchor);
    function layout(){
      if(mobileLayout.matches)$('city-tools').prepend(dock);
      else anchor.after(dock);
      setMobileDrawer('compact');
    }
    layout();
    mobileLayout.addEventListener('change',layout);
    $('city-sheet-toggle').addEventListener('click',()=>setMobileDrawer($('app').classList.contains('city-drawer-expanded')?'compact':'city'));
    $('tools-sheet-toggle').addEventListener('click',()=>setMobileDrawer($('app').classList.contains('tools-drawer-expanded')?'compact':'tools'));
  }

  // ------------------------------ Events -------------------------------
  function attachEvents() {
    setupMobileDrawers();
    $('city-select').addEventListener('change',e=>{
      const city=S.cities.find(c=>c.id===e.target.value);
      if(city)loadCity(city);
    });
    let planFrame=0;
    $('budget').addEventListener('input',()=>{
      if(!planFrame)planFrame=requestAnimationFrame(()=>{planFrame=0;updatePlan();});
    });
    $('heatmap-toggle').addEventListener('change',()=>{
      if(!$('heatmap-toggle').checked&&S.rasterView)setRasterView(false);
      else drawLayers();
    });
    $('raster-view').addEventListener('click',()=>setRasterView(!S.rasterView));
    $('day-slider').addEventListener('input',e=>{
      stopStory(false);pauseSun(false);S.day=+e.target.value;updateSun(true);
    });
    $('time-slider').addEventListener('input',e=>{
      stopStory(false);pauseSun(false);S.minute=+e.target.value;updateSun();
    });
    $('play-btn').addEventListener('click',()=>{if(S.story)stopStory(false);toggleSun();});
    $('rank-toggle').addEventListener('click',()=>{
      const expanded=$('rank-toggle').getAttribute('aria-expanded')==='true';
      $('rank-toggle').setAttribute('aria-expanded',String(!expanded));
      $('rank-body').hidden=expanded;
    });
    $('close-detail').addEventListener('click',closeInspector);
    $('focus-roof').addEventListener('click',()=>focusRoof(S.inspected));
    $('zoom-in').addEventListener('click',()=>S.map?.zoomIn({duration:350}));
    $('zoom-out').addEventListener('click',()=>S.map?.zoomOut({duration:350}));
    $('north').addEventListener('click',()=>S.map?.resetNorth({duration:500}));
    $('reset-view').addEventListener('click',()=>{stopStory();if(S.rasterView)setRasterView(false,false);closeInspector();resetCamera();});
    $('story-btn').addEventListener('click',()=>S.story?stopStory():window.SolarGlobe?.startStory());
    $('story-stop').addEventListener('click',()=>{stopStory();$('story-banner').hidden=true;});
    document.addEventListener('keydown',e=>{
      if(document.body.classList.contains('globe-active'))return;
      if(e.code==='Space'&&!e.repeat&&!/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName)&&!e.target.isContentEditable) {
        e.preventDefault();if(S.story)stopStory(false);toggleSun();
      }
      if(e.key==='Escape'){if(S.story)stopStory();else if(S.inspected)closeInspector();}
    });
    let resizeTimer=0;
    window.addEventListener('resize',()=>{
      clearTimeout(resizeTimer);
      resizeTimer=setTimeout(()=>{if(S.map)S.map.jumpTo({padding:cameraPadding()});},120);
    });
  }

  async function refreshCities() {
    if(!S.ready||S.story||S.playing||$('city-select').disabled||document.body.classList.contains('globe-active'))return;
    const cities=await listCities();
    if(!cities?.length)return;
    if(S.mock) {
      // Once the GPU engine publishes a complete city, switch from demo to
      // real data without requiring a page reload.
      const preferred=cities.find(c=>c.id==='nyc');
      const previous=S.cities;
      S.cities=preferred?cities:[...cities,...SAMPLE_CITIES];cityOptions();
      if(preferred){
        const ok=await loadCity(preferred);
        if(!ok){S.cities=previous;cityOptions();}
      }
    } else if (cities.map(c=>c.id).join(',')!==S.cities.map(c=>c.id).join(',')) {
      S.cities=cities;cityOptions();
    }
  }

  async function loadCityLibraries() {
    // These large UMD bundles are not needed on the globe. Load local pinned
    // copies only after a visitor requests a city; CDN remains a fallback.
    const scripts=[
      [()=>!!window.maplibregl,'vendor/maplibre-gl.js'],
      [()=>!!window.deck,'vendor/deck.gl.js']
    ];
    function loadScript(src){
      return new Promise(resolve=>{
        const node=document.createElement('script');
        node.src=src;node.onload=()=>resolve(true);node.onerror=()=>resolve(false);
        document.head.append(node);
      });
    }
    for(const [available,src] of scripts){
      if(available())continue;
      if(await loadScript(src)&&available())continue;
      const cdn=document.querySelector('script[data-src="'+src+'"]')?.dataset.cdn;
      if(cdn)await loadScript(cdn);
    }
  }

  // The globe is the landing view; initialize the expensive city renderer
  // only when a visitor requests a twin. Keep the layout mounted for padding.
  attachEvents();
  let cityLibraryPromise;
  async function openTwin(id,onProgress) {
    onProgress?.('Loading the city renderer…');
    const libraries=(cityLibraryPromise ||= loadCityLibraries());
    const cities = await listCities() || [];
    const city = cities.find(c=>c.id===id);
    if (!city && id!=='nyc') return false;
    S.cities = city ? cities : [...cities, ...SAMPLE_CITIES];
    cityOptions();
    if (S.ready && S.city?.id === (city?.id || SAMPLE_CITIES[0].id)) {
      resetCamera(false);
      return true;
    }
    if (await loadCity(city || SAMPLE_CITIES[0],{initial:!S.ready,onProgress,libraries})) return true;
    // A partially-published NYC can still be explored in the labeled preview.
    if (id==='nyc') {
      S.cities = [...cities.filter(c=>c.id!=='nyc'), ...SAMPLE_CITIES];
      cityOptions();
      return loadCity(SAMPLE_CITIES[0],{initial:!S.ready,onProgress,libraries});
    }
    return false;
  }
  setInterval(refreshCities,30000);

  // A read-only snapshot for smoke tests and demo diagnostics.
  window.SolarTwin=Object.freeze({
    snapshot:()=>({
      ready:S.ready,mock:S.mock,city:S.city?.id,buildings:S.buildings.length,
      parts:S.parts.length,selected:S.selected.size,budget:S.budget,spent:S.spent,
      plan:S.selectedTotals,day:S.day,minute:S.minute,playing:S.playing,
      story:!!S.story,raster:!!S.raster,rasterView:S.rasterView,hasMap:!!S.map,hasOverlay:!!S.overlay,
      range:S.range?.slice(),totals:S.meta?.totals,
      view:S.map?{center:S.map.getCenter().toArray(),zoom:S.map.getZoom(),pitch:S.map.getPitch(),bearing:S.map.getBearing()}:null,
      sun:S.meta?solarPosition(S.day,S.minute,S.meta.lat,S.meta.lon,S.meta.tz_offset_h):null
    }),
    solarPosition,
    listCities,getCityMeta,openTwin,startStory,
    leaveCity:()=>{stopStory();pauseSun(false);hideTooltip();setMobileDrawer('compact');},
    resizeCity:()=>{S.map?.resize();},
    pickAt:(x,y)=>{
      try{
        const info=S.overlay?.pickObject({x,y,radius:3});
        return info?{picked:info.picked,layer:info.layer?.id,id:info.object?.building?.p?.id,index:info.index}:null;
      }catch(error){return {error:error.message};}
    }
  });

})();
