import { createScene } from './scene.js';
import { loadCity, listCities } from './city-data.js';

const $ = id => document.getElementById(id);
const set = (id, value) => { $(id).textContent = value; };
const formatter = (digits = 0) => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits });
const validNumber = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const fmt = (value, digits = 0) => validNumber(value) ? formatter(digits).format(Number(value)) : '—';
const validId = /^[a-zA-Z0-9_-]+$/;
const requestedCity = new URLSearchParams(location.search).get('city') || 'nyc';
let cityId = validId.test(requestedCity) ? requestedCity : 'nyc';
let scene, currentCity = null, pending = null, cityList = [], view = 'solar', autoOrbit = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let refreshTimer = 0, retrying = false;
const thresholdInput = $('shade-threshold');

function setOrbit(enabled, apply = true) {
  autoOrbit = Boolean(enabled);
  if (apply) scene?.setAutoOrbit(autoOrbit);
  const button = $('orbit-toggle');
  button.setAttribute('aria-pressed', String(autoOrbit));
  const label = autoOrbit ? 'Pause cinematic orbit' : 'Resume cinematic orbit';
  button.setAttribute('aria-label', label);
  button.title = label;
}

function setThreshold() {
  const threshold = Number(thresholdInput.value);
  set('threshold-value', `${Math.round(threshold * 100)}%`);
  thresholdInput.style.setProperty('--fill', `${threshold / 1.2 * 100}%`);
  thresholdInput.setAttribute('aria-valuetext', `${Math.round(threshold * 100)} percent of unshaded sunlight`);
  scene?.setThreshold(view === 'solar' ? threshold : 0);
}

function updateLegend() {
  const ticks = $('legend-ticks');
  const isHeight = view === 'height';
  const maximum = isHeight ? scene?.getMaxHeight() : (Number(currentCity?.meta?.unshaded_kwh_m2_year) || 0) * 1.2;
  set('legend-heading', isHeight ? 'BUILT ENVIRONMENT' : 'ANNUAL IRRADIANCE');
  set('legend-title', isHeight ? 'Rooftop elevation' : 'Rooftop sunlight');
  set('legend-unit', isHeight ? 'metres' : 'kWh/m²/yr');
  set('legend-low', isHeight ? 'LOW RISE' : 'SHADED');
  set('legend-high', isHeight ? 'HIGH RISE' : 'HIGHEST IRRADIANCE');
  $('color-ramp').style.background = isHeight
    ? 'linear-gradient(90deg,#14266b,#1d6aaa,#15b7cd,#76efd3,#fff5c4)'
    : 'linear-gradient(90deg,#0d0887,#7e03a8,#cc4778,#f89540,#f0f921)';
  ticks.replaceChildren(...Array.from({length:5}, (_, i) => {
    const span = document.createElement('span');
    span.textContent = i === 0 ? '0' : maximum ? fmt(maximum * i / 4, maximum < 20 ? 1 : 0) : '—';
    return span;
  }));
}

function setView(next) {
  view = next === 'height' ? 'height' : 'solar';
  scene?.setView(view);
  for (const name of ['solar', 'height']) {
    const active = name === view;
    const button = $(`${name}-mode`);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  thresholdInput.disabled = view === 'height';
  thresholdInput.closest('.filter-panel').classList.toggle('disabled', view === 'height');
  set('threshold-hint', view === 'height' ? 'Switch to Solar view to filter by annual sunlight.' : 'Dim rooftops below this fraction of unshaded sunlight.');
  setThreshold();
  updateLegend();
}

function updateMetadata(city) {
  const {meta, synthetic, data} = city;
  const totals = meta.totals || {};
  const count = Number(meta.splat_count) || data.length / 4;
  const name = meta.name || cityId;
  set('city-name', name);
  document.title = `Gaussian Twin · ${name} | SolarTwin`;
  set('splat-count', `${fmt(count)} splats`);
  set('render-caption', synthetic ? 'each colored by illustrative annual sunlight' : 'each colored by ray-traced annual sunlight');
  set('source-label', synthetic ? 'SYNTHETIC PREVIEW' : 'RAY-TRACED DATA');
  const badge = $('source-badge');
  badge.className = `status-chip${synthetic ? ' preview' : ''}`;
  badge.title = synthetic ? 'Illustrative geometry and solar shading; not actual city measurements.' : 'Solar irradiance and building geometry loaded from SolarTwin’s published data.';
  const annual = Number(totals.annual_mwh);
  const useGWh = annual >= 1000;
  set('energy-value', validNumber(totals.annual_mwh) ? fmt(useGWh ? annual / 1000 : annual, useGWh ? 1 : annual < 100 ? 1 : 0) : '—');
  set('energy-unit', useGWh ? 'GWh' : 'MWh');
  set('homes-value', fmt(totals.homes_powered));
  set('co2-value', fmt(totals.co2_t));
  set('capacity-value', validNumber(totals.pv_kwp) ? `${fmt(Number(totals.pv_kwp) / 1000, 1)} MWp` : '—');
  set('shade-value', validNumber(totals.avg_shade_loss) ? `${fmt(Number(totals.avg_shade_loss) * 100, 1)}%` : '—');
  set('resolution-text', `${fmt(meta.splat_res_m, 1)} m per splat`);
  const engine = meta.engine;
  const engineText = synthetic ? 'ILLUSTRATIVE HORIZON SHADING · NOT RAY-TRACED' : [
    'RAY-TRACED SOLAR',
    engine?.n_azimuth ? `${fmt(engine.n_azimuth)} AZIMUTHS` : null,
    engine?.hours ? `${fmt(engine.hours)} H WEATHER` : null
  ].filter(Boolean).join(' · ');
  set('engine-text', engineText);
  $('engine-text').title = typeof engine === 'string' ? engine : JSON.stringify(engine || {});
  set('footer-status', 'LIVE 3D · GAUSSIAN-STYLE RENDERING');
  $('preview-alert').hidden = !synthetic;
  document.documentElement.dataset.source = synthetic ? 'synthetic' : 'real';
  updateLegend();
}

async function applyCity(city) {
  set('loading-detail', 'Preparing Gaussian splats…');
  await scene.setCity(city);
  currentCity = city;
  setOrbit(autoOrbit);
  setView(view);
  updateMetadata(city);
  $('loading-screen').classList.add('loaded');
  $('error-screen').hidden = true;
  document.documentElement.dataset.ready = 'true';
  clearTimeout(refreshTimer);
  if (city.synthetic) refreshTimer = setTimeout(checkLive, 30000);
}

async function fetchCities() {
  try {
    cityList = await listCities();
    if (!cityList.some(c => c.id === cityId)) cityList = [...cityList, {id:cityId, name:currentCity?.meta?.name || cityId}];
    const select = $('city-select');
    select.replaceChildren(...cityList.map(city => {
      const option = document.createElement('option');
      option.value = city.id;
      option.textContent = city.name;
      return option;
    }));
    select.value = cityId;
    $('city-select-wrap').hidden = cityList.length < 2;
  } catch (_) { /* City selection is optional; direct URLs still work. */ }
}

async function openCity(id, {force = false} = {}) {
  if (!validId.test(id)) return;
  if (!force && id === cityId && currentCity) return;
  clearTimeout(refreshTimer);
  pending?.abort();
  const request = new AbortController();
  pending = request;
  cityId = id;
  currentCity = null;
  const url = new URL(location.href);
  if (url.searchParams.get('city') !== id) {
    url.searchParams.set('city', id);
    history.replaceState({}, '', url);
  }
  $('loading-screen').classList.remove('loaded');
  $('error-screen').hidden = true;
  $('source-badge').className = 'status-chip loading';
  set('source-label', 'LOADING MODEL');
  set('loading-detail', 'Reading the radiance cloud…');
  document.documentElement.dataset.ready = 'false';
  try {
    const city = await loadCity(id, {signal:request.signal});
    if (request.signal.aborted || pending !== request) return;
    await applyCity(city);
    fetchCities();
  } catch (error) {
    if (request.signal.aborted) return;
    showError(error);
  } finally {
    if (pending === request) pending = null;
  }
}

async function checkLive() {
  if (retrying || !currentCity?.synthetic) return;
  clearTimeout(refreshTimer);
  retrying = true;
  const originalCity = currentCity;
  const id = cityId;
  const retryButton = $('retry-model');
  retryButton.disabled = true;
  retryButton.textContent = 'Checking…';
  try {
    const city = await loadCity(id, {fallback:false});
    if (id === cityId && currentCity === originalCity) {
      await applyCity(city);
      fetchCities();
    }
  } catch (_) {
    if (currentCity === originalCity) refreshTimer = setTimeout(checkLive, 30000);
  } finally {
    retrying = false;
    retryButton.disabled = false;
    retryButton.textContent = 'Retry';
  }
}

function showError(error) {
  $('loading-screen').classList.add('loaded');
  $('error-screen').hidden = false;
  set('error-message', `The Gaussian viewer could not start. ${error?.message || error || 'Check that WebGL is available and try again.'}`);
  set('source-label', 'MODEL UNAVAILABLE');
  document.documentElement.dataset.ready = 'error';
}

function initialise() {
  try {
    scene = createScene({container:$('scene'), onStatus: status => {
      if (status?.type === 'interaction') setOrbit(status.autoOrbit, false);
    }});
    setOrbit(autoOrbit);
    setThreshold();
    openCity(cityId, {force:true});
  } catch (error) { showError(error); }
}

thresholdInput.addEventListener('input', setThreshold);
$('solar-mode').addEventListener('click', () => setView('solar'));
$('height-mode').addEventListener('click', () => setView('height'));
$('orbit-toggle').addEventListener('click', () => setOrbit(!autoOrbit));
$('reset-camera').addEventListener('click', () => scene?.resetCamera());
$('retry-model').addEventListener('click', checkLive);
$('try-again').addEventListener('click', () => scene ? openCity(cityId,{force:true}) : location.reload());
$('city-select').addEventListener('change', e => openCity(e.target.value));
window.addEventListener('pagehide', event => {if (!event.persisted) {clearTimeout(refreshTimer);pending?.abort();scene?.dispose();}});
initialise();
