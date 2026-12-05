#!/usr/bin/env python3
"""Real-data acceptance of the SolarTwin premium pass; no data modifications.

Run from repository root:
    PYTHONPATH=web/.test-deps python3 web/tests/premium_pass.py [--fps]
"""
from pathlib import Path
import argparse
import json
from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1]
BASE = 'http://127.0.0.1:8765/web/'
parser = argparse.ArgumentParser()
parser.add_argument('--fps', action='store_true')
args = parser.parse_args()

def read_city(cid):
    return json.loads((WEB.parent / 'data' / f'{cid}_meta.json').read_text())

def check_city(page, cid):
    state = page.evaluate('SolarTwin.snapshot()')
    assert state['ready'] and not state['mock'] and state['city'] == cid, state
    expected = read_city(cid)['totals']
    assert state['buildings'] == expected['n_buildings']
    for key in ('annual_mwh', 'pv_kwp', 'homes_powered', 'co2_t'):
        assert abs(state['totals'][key] - expected[key]) < 1e-6, key
    assert not page.locator('#map-error').is_visible()
    return state

def fps(page, name):
    result = page.evaluate("""() => new Promise(resolve => {
        const start = performance.now(), before = SolarTwin.snapshot().render.draws,
            globeBefore = SolarGlobe.snapshot().frames;
        let n=0, last=start, intervals=[];
        function frame(t) {
            n++; intervals.push(t-last); last=t;
            if(t-start>=5000) {
                intervals.sort((a,b)=>a-b);
                resolve({fps: +(n*1000/(t-start)).toFixed(2), frames:n,
                    elapsed:Math.round(t-start), p95_ms:+intervals[Math.floor(n*.95)].toFixed(1),
                    deckDraws:SolarTwin.snapshot().render.draws-before,
                    globeDraws:SolarGlobe.snapshot().frames-globeBefore});
            } else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    })""")
    print('FPS', name, json.dumps(result), flush=True)

errors = []
requests = []
with sync_playwright() as pw:
    browser = pw.chromium.launch(
        executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),
        headless=True, args=['--enable-unsafe-swiftshader','--use-gl=angle',
        '--use-angle=swiftshader','--disable-dev-shm-usage','--disable-background-networking'])
    page = browser.new_page(viewport={'width':1440,'height':900}, device_scale_factor=1)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type=='error' else None)
    page.on('request', lambda r: requests.append(r.url))
    page.goto(BASE,wait_until='domcontentloaded',timeout=90000)
    page.wait_for_function('SolarGlobe.snapshot().ready && SolarGlobe.snapshot().real && SolarGlobe.snapshot().published.length===17',timeout=90000)
    page.wait_for_function("!document.getElementById('globe-sun-label').hidden",timeout=30000)
    page.evaluate('document.fonts.ready')
    page.wait_for_timeout(2000)
    globe=page.evaluate('SolarGlobe.snapshot()')
    assert globe['rings']==17 and globe['labels']<=2 and globe['rendering']
    assert '1.2 T shadow rays' in page.locator('#globe-nyc-note').inner_text()
    assert page.locator('#gauss-link').get_attribute('href')=='gaussian/'
    assert not any(u.endswith(('_buildings.geojson','vendor/deck.gl.js','vendor/maplibre-gl.js')) for u in requests)
    if args.fps: fps(page,'globe')
    page.screenshot(path=str(WEB/'screenshot-globe.png'),timeout=60000)
    page.locator('#globe-explore').hover()
    page.wait_for_function("""()=>performance.getEntriesByType('resource').some(r=>r.name.endsWith('/nyc_buildings.geojson'))""", timeout=30000)
    assert sum(u.endswith('/nyc_buildings.geojson') for u in requests)==1
    page.locator('#globe-explore').click(timeout=90000)
    page.wait_for_function("SolarGlobe.snapshot().mode==='city' && SolarTwin.snapshot().ready",timeout=120000)
    page.mouse.move(20,20)
    page.wait_for_timeout(3000)
    state=check_city(page,'nyc')
    assert sum(u.endswith('/nyc_buildings.geojson') for u in requests)==1, requests
    assert not page.evaluate('SolarGlobe.snapshot().rendering')
    page.wait_for_function('!SolarTwin.snapshot().render.deckRunning',timeout=30000)
    page.screenshot(path=str(WEB/'screenshot-twin.png'),timeout=60000)
    idle=page.evaluate('SolarTwin.snapshot().render.draws')
    frozen=page.evaluate('SolarGlobe.snapshot().frames')
    if args.fps: fps(page,'city_idle')
    else: page.wait_for_timeout(1800)
    assert page.evaluate('SolarTwin.snapshot().render.draws')==idle
    assert page.evaluate('SolarGlobe.snapshot().frames')==frozen
    print('PASS lazy loading, hover prefetch, single city download, inactive globe, idle Deck',flush=True)

    # Confirm shadow light is redrawn without rebuilding the city data.
    page.locator('#time-slider').evaluate("(e)=>{e.value=900;e.dispatchEvent(new Event('input',{bubbles:true}));}")
    page.wait_for_function(f'SolarTwin.snapshot().minute===900 && SolarTwin.snapshot().render.draws>{idle}',timeout=30000)
    assert page.locator('#time-label').inner_text()=='15:00'
    page.locator('#play-btn').click()
    page.wait_for_function('SolarTwin.snapshot().playing')
    start=page.evaluate('SolarTwin.snapshot().minute')
    if args.fps: fps(page,'city_play')
    else: page.wait_for_function('(start)=>SolarTwin.snapshot().minute>start',arg=start,timeout=30000)
    page.locator('#play-btn').click()
    page.wait_for_function('!SolarTwin.snapshot().playing && !SolarTwin.snapshot().render.deckRunning',timeout=30000)
    page.locator('#city-next').click()
    page.wait_for_function("SolarGlobe.snapshot().beat===3 && !SolarTwin.snapshot().render.deckRunning",timeout=30000)
    assert page.locator('#plan-panel').is_visible() and not page.locator('.solar-dock').is_visible()
    page.wait_for_timeout(400)
    page.screenshot(path=str(WEB/'screenshot-plan.png'),timeout=60000)
    assert page.locator('.plan-metrics > div').count()==3
    page.locator('#budget').evaluate("(e)=>{e.value=0;e.dispatchEvent(new Event('input',{bubbles:true}));}")
    page.wait_for_function('SolarTwin.snapshot().selected===0 && SolarTwin.snapshot().budget===0')
    page.locator('#budget').evaluate("(e)=>{e.value=e.max;e.dispatchEvent(new Event('input',{bubbles:true}));}")
    page.wait_for_function('SolarTwin.snapshot().selected>100')
    plan=page.evaluate('SolarTwin.snapshot()')
    assert plan['spent']<=plan['budget']+0.01
    page.locator('#rank-toggle').click()
    assert page.locator('#rank-list').is_visible()
    page.locator('#rank-toggle').click()
    print('PASS real NYC data, shadow slider, day playback, plan/budget/rank',flush=True)

    page.locator('#globe-back').click()
    page.wait_for_function("SolarGlobe.snapshot().mode==='globe' && SolarGlobe.snapshot().rendering")
    page.wait_for_timeout(1000)
    assert not page.evaluate('SolarTwin.snapshot().render.active || SolarTwin.snapshot().render.deckRunning')
    idle=page.evaluate('SolarTwin.snapshot().render.draws')
    page.wait_for_timeout(800)
    assert page.evaluate('SolarTwin.snapshot().render.draws')==idle
    page.locator('#atlas-sheet-toggle').click()
    page.locator('#globe-search').fill('London')
    london=page.locator('#globe-city-list [data-twin="london"]')
    london.hover()
    page.wait_for_function("""()=>performance.getEntriesByType('resource').some(r=>r.name.endsWith('/london_buildings.geojson'))""",timeout=30000)
    london.click()
    page.wait_for_function("SolarGlobe.snapshot().mode==='city' && SolarTwin.snapshot().city==='london' && SolarTwin.snapshot().ready",timeout=90000)
    check_city(page,'london')
    print('PASS return to globe, hidden city sleeps, searchable atlas, London contract',flush=True)
    assert not errors, errors
    print('PASS desktop premium screenshots, zero console errors',flush=True)
    browser.close()
