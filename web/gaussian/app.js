import { Viewer, SplatBuffer, SplatParser, SceneRevealMode, RenderMode, SplatRenderMode } from '@mkkellogg/gaussian-splats-3d';
import { RelightData, photoRGB } from './relight.js';
import { createColorBuffer, uploadColorBuffer } from './color-buffer.js';

const $ = id => document.getElementById(id);
const dataRoot = new URL('../../data/gs/', import.meta.url);
const ROW_BYTES = 32;
const initialPosition = [560, 650, 600];
const initialTarget = [0, 0, 0];
const rawFiles = new Map();
let viewer = null;
let mode = 'photo';
let busy = false;
let orbiting = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let failureAction = null;
let stopRendering = null;
let waitForRender = null;
let geometrySource = 'photo';
let annualMatchesPhoto = null;
let originalRGB = null;
let annualRGB = null;
let relightData = null;
let day = 0, hour = 16, rendering = 'relit';
let playTimer = null, liveFrame = null;
let pendingColorUpload = null;
let colorPlane = null;
let colorRevision = 0, renderedRevision = 0;
let latestRequestAt = 0;
const state = document.body.dataset;

function loading(title, detail, percent = null) {
  $('loading').hidden = false;
  $('retry').hidden = true;
  $('loading-label').textContent = title;
  $('loading-detail').textContent = detail;
  $('loading-progress').hidden = false;
  if (percent === null) {
    $('loading-progress').removeAttribute('value');
    $('loading-value').textContent = '';
  } else {
    $('loading-progress').value = percent;
    $('loading-value').textContent = Math.round(percent) + '%';
  }
}

function failed(error, retry) {
  $('loading').hidden = false;
  $('loading-label').textContent = 'Unable to load reconstruction';
  $('loading-detail').textContent = error instanceof Error ? error.message : String(error);
  $('loading-value').textContent = '';
  $('loading-progress').hidden = true;
  $('retry').hidden = false;
  failureAction = retry;
}

function setBusy(value) {
  busy = value;
  for (const id of ['photo', 'solar', 'live', 'orbit']) $(id).disabled = value || !viewer;
  document.body.dataset.state = value ? 'loading' : viewer ? 'ready' : 'error';
}

function showLegend() {
  const annual = mode === 'solar', energy = mode === 'live' && rendering === 'energy';
  $('legend').hidden = !(annual || energy);
  $('legend-label').textContent = annual ? '% of open-sky sunlight' : 'Instantaneous solar power · W/m²';
  $('legend-ticks').innerHTML = annual
    ? '<span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span>'
    : '<span>0</span><span>250</span><span>500</span><span>750</span><span>1000</span>';
}

function showMode(next) {
  mode = next;
  state.view = mode;
  for (const id of ['photo', 'solar', 'live']) $(id).setAttribute('aria-pressed', String(mode === id));
  $('live-controls').hidden = mode !== 'live';
  showLegend();
}

function setOrbit(value) {
  orbiting = value;
  if (viewer?.controls) {
    const controls = viewer.controls;
    controls.autoRotate = value && !busy;
    // Auto-orbit is continuous on its own. Disable damping for it so pausing
    // immediately stops the camera, rather than rendering a long inertial tail.
    controls.enableDamping = false;
    if (!value) {
      controls.update();
      controls.enableDamping = true;
    }
  }
  $('orbit').setAttribute('aria-pressed', String(value));
  $('orbit').textContent = value ? 'Pause orbit' : 'Resume orbit';
}

async function fetchSplat(next) {
  if (rawFiles.has(next)) return rawFiles.get(next);
  const label = next === 'photo' ? 'photo' : 'sunlight';
  loading('Loading ' + label + ' reconstruction', 'Downloading the captured campus…', 0);
  const response = await fetch(new URL('sciart_' + next + '.splat', dataRoot), {cache: 'no-cache'});
  if (!response.ok) throw new Error('The ' + label + ' scene is not available (HTTP ' + response.status + ').');
  const total = Number(response.headers.get('Content-Length'));
  let raw;
  if (response.body && total > 0) {
    const reader = response.body.getReader();
    raw = new Uint8Array(total);
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // A compressed HTTP response can report wire bytes rather than decoded bytes.
      if (received + value.length > raw.length) {
        const expanded = new Uint8Array(Math.max(raw.length * 2, received + value.length));
        expanded.set(raw);
        raw = expanded;
      }
      raw.set(value, received);
      received += value.length;
      loading('Loading ' + label + ' reconstruction',
        (received / 1048576).toFixed(1) + ' MB downloaded', Math.min(100, received / total * 100));
    }
    if (received !== raw.length) raw = raw.slice(0, received);
  } else {
    raw = new Uint8Array(await response.arrayBuffer());
  }
  if (!raw.byteLength || raw.byteLength % ROW_BYTES !== 0) {
    throw new Error('The ' + label + ' file is incomplete or not a 32-byte .splat file.');
  }
  rawFiles.set(next, raw);
  return raw;
}

// The upstream parser transforms the standard .splat rows into its native
// SplatBuffer (linear scales, normalized wxyz rotations and RGBA). Direct
// decoding preserves every row's index; no point or billboard fallback.
function decodeSplat(raw) {
  const count = raw.byteLength / ROW_BYTES;
  const { splatBuffer, splatBufferDataOffsetBytes } = SplatBuffer.preallocateUncompressed(count, 0);
  SplatParser.parseToUncompressedSplatBufferSection(0, count - 1,
    raw.buffer, raw.byteOffset, splatBuffer.bufferData, splatBufferDataOffsetBytes);
  return splatBuffer;
}

function createViewer(pose) {
  const aspect = $('viewer').clientWidth / Math.max(1, $('viewer').clientHeight);
  const fit = Math.min(2.9, Math.max(1, 1.15 / aspect));
  const result = new Viewer({
    rootElement: $('viewer'),
    selfDrivenMode: false,
    cameraUp: [0, 1, 0],
    initialCameraPosition: pose?.position ?? initialPosition.map(v => v * fit),
    initialCameraLookAt: pose?.target ?? initialTarget,
    sharedMemoryForWorkers: false,
    gpuAcceleratedSort: false,
    integerBasedSort: false, // campus-scale coordinates: avoid fixed-point overflow
    ignoreDevicePixelRatio: true,
    dynamicScene: false,
    optimizeSplatData: false,
    freeIntermediateSplatData: false, // keep the packed texture for recoloring
    halfPrecisionCovariancesOnGPU: false,
    splatRenderMode: SplatRenderMode.ThreeD,
    sceneRevealMode: SceneRevealMode.Instant,
    renderMode: RenderMode.OnChange
  });
  // Keep CSS pixels and Gaussian focal/viewport uniforms in agreement.
  const pixelRatio = Math.min(window.devicePixelRatio || 1,
    window.matchMedia('(max-width: 899px)').matches ? 1.25 : 1.75);
  result.devicePixelRatio = pixelRatio;
  result.getSplatMesh().devicePixelRatio = pixelRatio;
  result.renderer.setPixelRatio(pixelRatio);
  result.renderer.setSize($('viewer').clientWidth, $('viewer').clientHeight);
  state.pixelRatio = String(pixelRatio);
  state.cameraElevation = String(Math.atan2(result.camera.position.y - result.controls.target.y,
    Math.hypot(result.camera.position.x - result.controls.target.x, result.camera.position.z - result.controls.target.z)) * 180 / Math.PI);
  result.camera.far = 5000;
  result.camera.near = 0.5;
  result.camera.updateProjectionMatrix();
  // Do not expose the upstream library's debugging key commands (including
  // point-cloud mode, scale overrides, and camera-up changes).
  window.removeEventListener('keydown', result.keyDownListener);
  result.controls.minDistance = 15;
  result.controls.maxDistance = 3500;
  result.controls.maxPolarAngle = Math.PI * 0.49;
  result.controls.autoRotateSpeed = 0.37;
  result.controls.autoRotate = false;
  result.controls.update();
  result.renderer.domElement.setAttribute('aria-label', '3D Gaussian-splat campus rendering');
  result.renderer.domElement.addEventListener('pointerdown', () => setOrbit(false));
  result.renderer.domElement.addEventListener('wheel', () => setOrbit(false), { passive: true });
  return result;
}

// Let at most one Gaussian draw be outstanding. On a software WebGL device
// a single large scene can take seconds per frame; queueing at display refresh
// rate would starve the compositor and delay both controls and screenshots.
function startRendering(result) {
  const gl = result.renderer.getContext();
  let frameId, fence = null, previous = performance.now();
  let submitted = 0, submittedRevision = 0;
  const waiters = [];
  function frame(now) {
    frameId = requestAnimationFrame(frame);
    if (document.hidden) { previous = now; return; }
    if (gl.isContextLost() || result.isDisposingOrDisposed()) {
      waiters.splice(0).forEach(w => w.reject(new Error('The WebGL context was lost. Reload to try again.')));
      return;
    }
    if (fence) {
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(fence);
      fence = null;
      if (submittedRevision > renderedRevision) {
        renderedRevision = submittedRevision;
        state.renderedRevision = String(renderedRevision);
        if (renderedRevision === colorRevision) {
          state.livePending = 'false';
          state.displayMs = (performance.now() - latestRequestAt).toFixed(2);
        }
      }
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].target <= submitted) waiters.splice(i, 1)[0].resolve();
      }
    }
    const elapsed = Math.min(100, now - previous);
    previous = now;
    if (result.controls.autoRotate) {
      result.controls.autoRotateSpeed = .37 * Math.max(.1, elapsed / (1000 / 60));
    }
    if (pendingColorUpload) uploadPendingColors(result);
    result.update();
    if (result.shouldRender()) {
      result.render();
      result.consecutiveRenderFrames++;
      submitted++;
      submittedRevision = colorRevision;
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      if (!fence) {
        renderedRevision = submittedRevision;
        state.renderedRevision = String(renderedRevision);
        state.livePending = 'false';
        waiters.splice(0).forEach(w => w.resolve());
      }
    } else {
      result.consecutiveRenderFrames = 0;
    }
    result.renderNextFrame = false;
  }
  frameId = requestAnimationFrame(frame);
  return {
    stop() {
      cancelAnimationFrame(frameId);
      if (fence && !gl.isContextLost()) gl.deleteSync(fence);
      waiters.splice(0).forEach(w => w.reject(new Error('Rendering stopped.')));
    },
    nextFrame() {
      result.forceRenderNextFrame();
      return new Promise((resolve, reject) => waiters.push({target: submitted + 1, resolve, reject}));
    }
  };
}

async function build(raw, source = 'photo') {
  loading('Preparing 3D Gaussians', 'Decoding anisotropic covariance and sorting depth…');
  // Paint the status before CPU-heavy preparation.
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const pose = viewer ? { position: viewer.camera.position.toArray(), target: viewer.controls.target.toArray() } : null;
  if (viewer) {
    const root = $('viewer');
    stopRendering?.();
    colorPlane?.texture.dispose();
    colorPlane = null;
    await viewer.dispose();
    // The upstream dispose removes even a supplied root element from body.
    root.replaceChildren();
    document.body.prepend(root);
  }
  pendingColorUpload = null;
  viewer = createViewer(pose);
  geometrySource = source;
  const splatBuffer = decodeSplat(raw);
  await viewer.addSplatBuffers([splatBuffer], [{ splatAlphaRemovalThreshold: 1 }], true, false, false);
  // The pinned renderer marks its reveal region as changing even in Instant
  // mode until the hidden fade accumulator catches up. Finish it explicitly
  // to avoid unnecessary redraws (especially on software GPUs).
  const mesh = viewer.getSplatMesh();
  mesh.visibleRegionFadeStartRadius = mesh.visibleRegionBufferRadius;
  mesh.updateVisibleRegionFadeDistance(SceneRevealMode.Instant);
  colorPlane = createColorBuffer(viewer, mesh.getSplatCount());
  state.colorBackend = colorPlane ? 'compact-r32ui' : 'native-rgba32ui';
  state.colorBytes = String(colorPlane ? colorPlane.data.byteLength : Math.ceil(mesh.getSplatCount()/4096)*4096*16);
  const loop = startRendering(viewer);
  stopRendering = loop.stop;
  waitForRender = loop.nextFrame;
  await waitForRender();
}

// Both files share geometry. Verify every non-RGB byte before using the fast
// path, so changing the colors never silently misregisters a different scene.
// If the files differ in geometry or opacity, rebuild instead.
function hasIdenticalGeometry(a, b) {
  if (a.length !== b.length) return false;
  const aa = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
  const bb = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  for (let i = 0; i < aa.length; i += 8) {
    for (let j = 0; j < 6; j++) if (aa[i + j] !== bb[i + j]) return false;
    if ((aa[i + 6] >>> 24) !== (bb[i + 6] >>> 24) || aa[i + 7] !== bb[i + 7]) return false;
  }
  return true;
}

// GaussianSplats3D 0.4.7 stores one packed RGBA + XYZ texel per splat.
// RGB and alpha are separate from the geometry; update the existing texture
// without reallocating geometry, covariances, or depth-sort data structures.
function queueColors(rgb, started = performance.now()) {
  const mesh = viewer.getSplatMesh();
  const count = rgb.length;
  if (mesh.getSplatCount() !== count)
    throw new Error('Color rows do not match the loaded Gaussian mesh.');
  if (colorPlane) {
    // A single contiguous copy: the shader retains native opacity and XYZ.
    colorPlane.data.set(rgb);
    colorPlane.enabled.value = 1;
    mesh.material.uniformsNeedUpdate = true;
  } else {
    const textures = mesh.getSplatDataTextures();
    const packed = textures.centerColors.data;
    const base = textures.baseData.colors;
    if (!packed || !base) throw new Error('The Gaussian color buffer is unavailable.');
    const baseRGBA = new Uint32Array(base.buffer, base.byteOffset, base.byteLength / 4);
    for (let i = 0, dst = 0; i < count; i++, dst += 4) {
      packed[dst] = (packed[dst] & 0xff000000) | rgb[i];
      baseRGBA[i] = (baseRGBA[i] & 0xff000000) | rgb[i];
    }
  }
  const computeMs = performance.now() - started;
  colorRevision++;
  latestRequestAt = started;
  pendingColorUpload = {mesh, plane: colorPlane, count, computeMs, revision: colorRevision};
  state.colorRevision = String(colorRevision);
  state.computeMs = computeMs.toFixed(2);
  state.livePending = 'true';
  viewer.forceRenderNextFrame();
}

// Only upload the occupied texture rows, after the prior GPU draw completes.
// This is the same texSubImage2D operation as the library's updateDataTexture
// helper, with Three.js's state cache handling the binding instead of a
// synchronous GL getParameter. A first-use texture falls back to DataTexture.
function uploadPendingColors(result) {
  const {mesh, plane, count, computeMs, revision} = pendingColorUpload;
  pendingColorUpload = null;
  const t0 = performance.now();
  if (plane) {
    uploadColorBuffer(result.renderer, plane);
  } else {
    const descriptor = mesh.getSplatDataTextures().centerColors;
    const props = result.renderer.properties.get(descriptor.texture);
    if (props?.__webglTexture) {
      const gl = result.renderer.getContext();
      const width = descriptor.size.x, height = Math.ceil(count / width);
      const occupied = descriptor.data.subarray(0, width * height * 4);
      result.renderer.state.bindTexture(gl.TEXTURE_2D, props.__webglTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height,
        gl.RGBA_INTEGER, gl.UNSIGNED_INT, occupied);
      result.renderer.state.unbindTexture();
    } else {
      descriptor.texture.needsUpdate = true;
    }
  }
  const uploadMs = performance.now() - t0;
  state.uploadMs = uploadMs.toFixed(2);
  state.colorMs = (computeMs + uploadMs).toFixed(2);
  state.uploadRevision = String(revision);
  result.forceRenderNextFrame();
}

async function loadRelight() {
  if (relightData) return;
  loading('Loading live sun', 'Downloading per-Gaussian visibility and normals…', 0);
  const [metaResponse, binResponse] = await Promise.all([
    fetch(new URL('sciart_relight.json', dataRoot), {cache: 'no-cache'}),
    fetch(new URL('sciart_relight.bin', dataRoot), {cache: 'no-cache'}),
  ]);
  if (!metaResponse.ok || !binResponse.ok) throw new Error('Live sun data is not available.');
  const meta = await metaResponse.json();
  const total = Number(binResponse.headers.get('Content-Length'));
  let raw;
  if (binResponse.body && total > 0) {
    const reader = binResponse.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      loading('Loading live sun', (received / 1048576).toFixed(1) + ' MB downloaded',
        Math.min(100, received / total * 100));
    }
    raw = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.length; }
  } else {
    raw = new Uint8Array(await binResponse.arrayBuffer());
  }
  loading('Preparing live sun', 'Decoding all three seasons and surface normals…');
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const t0 = performance.now();
  relightData = new RelightData(meta, raw, originalRGB);
  state.relightDecodeMs = (performance.now() - t0).toFixed(2);
}

function updateLiveControls() {
  $('hour').value = String(hour);
  $('hour-value').textContent = String(hour).padStart(2, '0') + ':00';
  for (let i = 0; i < 3; i++) $('day-' + i).setAttribute('aria-pressed', String(day === i));
  for (const id of ['relit', 'energy']) $(id).setAttribute('aria-pressed', String(id === rendering));
  state.rendering = rendering;
  state.day = String(day);
  state.hour = String(hour);
  showLegend();
}

function updateLiveReadout(stats) {
  const el = Math.round(stats.elevation), roof = Math.round(stats.openRoof);
  const shadow = Math.round(stats.shadowFraction * 100);
  $('live-readout').innerHTML = 'Sun <strong>' + el + '°</strong> · <strong>' + roof +
    ' W/m²</strong> on open roofs · <strong>' + shadow + '%</strong> of surfaces in shadow';
  $('live-readout').title = 'Open roofs = unoccluded horizontal surfaces. Shadow = Gaussian-count fraction with no positive direct irradiance (occluded, back-facing, or no DNI); not an area-weighted fraction.';
  state.sunElevation = String(stats.elevation);
  state.openRoof = String(stats.openRoof);
  state.shadowFraction = String(stats.shadowFraction);
  state.energyMax = String(stats.maximum);
}

function applyLive() {
  if (!relightData) return;
  const t0 = performance.now();
  const {colors, stats} = relightData.compute(day, hour, rendering);
  queueColors(colors, t0);
  updateLiveReadout(stats);
  updateLiveControls();
}

function scheduleLive() {
  updateLiveControls();
  if (liveFrame !== null) cancelAnimationFrame(liveFrame);
  liveFrame = requestAnimationFrame(() => {
    liveFrame = null;
    if (mode === 'live' && !busy) applyLive();
  });
}

function setPlaying(value) {
  if (playTimer !== null) clearInterval(playTimer);
  playTimer = null;
  $('play').setAttribute('aria-pressed', String(value));
  $('play').setAttribute('aria-label', value ? 'Pause time of day' : 'Play time of day');
  $('play').innerHTML = value ? '<span aria-hidden="true">Ⅱ</span> Pause' : '<span aria-hidden="true">▶</span> Play';
  if (value) {
    playTimer = setInterval(() => {
      // Do not run through invisible hours on slow software renderers.
      if (document.hidden || mode !== 'live' || busy || state.livePending === 'true') return;
      hour = hour === 20 ? 5 : hour + 1;
      scheduleLive();
    }, 700);
  }
}

function setCount(count) {
  $('subtitle').textContent = 'CityGaussian reconstruction from aerial photos (' +
    count.toLocaleString('en-US') + ' Gaussians) — sunlight ray-traced through the reconstructed geometry, trees included';
}

async function startup() {
  setBusy(true);
  try {
    const raw = await fetchSplat('photo');
    originalRGB = photoRGB(raw);
    setCount(raw.byteLength / ROW_BYTES);
    await build(raw, 'photo');
    showMode('photo');
    $('loading').hidden = true;
    setBusy(false);
    setOrbit(orbiting);
  } catch (error) {
    setBusy(false);
    state.state = 'error';
    for (const id of ['photo', 'solar', 'live', 'orbit']) $(id).disabled = true;
    failed(error, startup);
  }
}

async function ensurePhotoGeometry() {
  if (geometrySource !== 'photo') await build(rawFiles.get('photo'), 'photo');
}

async function switchMode(next) {
  if (busy || next === mode) return;
  setPlaying(false);
  if (liveFrame !== null) { cancelAnimationFrame(liveFrame); liveFrame = null; }
  setBusy(true);
  if (viewer.controls) viewer.controls.autoRotate = false;
  try {
    if (next === 'solar') {
      const raw = await fetchSplat('solar');
      if (annualMatchesPhoto === null) annualMatchesPhoto = hasIdenticalGeometry(rawFiles.get('photo'), raw);
      if (!annualRGB) annualRGB = photoRGB(raw);
      loading('Switching to annual sunlight', 'Updating the Gaussian colors…');
      if (annualMatchesPhoto) {
        await ensurePhotoGeometry();
        queueColors(annualRGB);
        await waitForRender();
      } else {
        await build(raw, 'solar');
      }
    } else if (next === 'live') {
      await loadRelight();
      await ensurePhotoGeometry();
      loading('Switching to live sun', 'Applying ray-traced visibility and irradiance…');
      applyLive();
      await waitForRender();
    } else {
      loading('Switching to photo', 'Restoring captured colors…');
      await ensurePhotoGeometry();
      queueColors(originalRGB);
      await waitForRender();
    }
    showMode(next);
    $('loading').hidden = true;
  } catch (error) {
    failed(error, () => switchMode(next));
  } finally {
    setBusy(false);
    setOrbit(orbiting);
  }
}

for (const id of ['photo', 'solar', 'live']) $(id).addEventListener('click', () => switchMode(id));
for (let i = 0; i < 3; i++) $('day-' + i).addEventListener('click', () => {
  if (busy || day === i) return;
  day = i; scheduleLive();
});
$('hour').addEventListener('input', event => {
  if (busy) return;
  hour = Number(event.target.value);
  scheduleLive();
});
for (const id of ['relit', 'energy']) $(id).addEventListener('click', () => {
  if (busy || rendering === id) return;
  rendering = id; scheduleLive();
});
$('play').addEventListener('click', () => setPlaying(playTimer === null));
$('orbit').addEventListener('click', () => setOrbit(!orbiting));
$('retry').addEventListener('click', () => failureAction?.());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) setPlaying(false);
  else viewer?.forceRenderNextFrame();
});

startup();
