#!/usr/bin/env python3
"""Simulate the exact GitHub Pages origin/subpath with 17 published fixtures.
No network deployment or data/ modifications; routes serve existing frontend
files and generated in-memory city contracts. Run from web/ with Playwright.
"""
import json
from pathlib import Path
from urllib.parse import urlsplit, unquote
from playwright.sync_api import sync_playwright
from contract_fixture import city, png

ROOT=Path(__file__).resolve().parents[2]
HOST='https://alanzhu2006.github.io'
PREFIX='/hackson_sustainability/'
IDS=['nyc','tokyo','barcelona','london','paris','shanghai','hongkong','singapore','dubai','delhi','nairobi','saopaulo','mexicocity','sydney','chicago','cairo','lagos']
NAMES=['New York','Tokyo','Barcelona','London','Paris','Shanghai','Hong Kong','Singapore','Dubai','Delhi','Nairobi','São Paulo','Mexico City','Sydney','Chicago','Cairo','Lagos']
mapping=dict(zip(NAMES,IDS))
world=json.loads((ROOT/'data/world.json').read_text())
files={}
manifest=[]
metas={}
for i, d in enumerate(world):
    cid=mapping.get(d['name'])
    d['twin']=cid
    if cid:
        info,meta,geo=city(cid,d['name']+' · Fixture',d['country'],d['lon'],d['lat'],0)
        rank=IDS.index(cid)+1
        meta['totals']['naive_overestimate']=1+rank*.05
        meta['totals']['unshaded_mwh']=meta['totals']['annual_mwh']*meta['totals']['naive_overestimate']
        manifest.append(info);metas[cid]=meta
        files[f'data/{cid}_meta.json']=('application/json',json.dumps(meta))
        files[f'data/{cid}_buildings.geojson']=('application/geo+json',json.dumps(geo))
        files[f'data/{cid}_irr.png']=('image/png',png())
assert set(metas)==set(IDS)
files['data/cities.json']=('application/json',json.dumps(manifest))
files['data/world.json']=('application/json',json.dumps(world))
requests=[]; errors=[]
def handle(route):
    path=unquote(urlsplit(route.request.url).path)
    requests.append(path)
    if not path.startswith(PREFIX): return route.fulfill(status=404,body='Escaped repository prefix')
    name=path.removeprefix(PREFIX)
    if name in files:
        content_type,body=files[name]
        return route.fulfill(content_type=content_type,body=body)
    if name.endswith('/') or not name: name+='index.html'
    if name.startswith('data/'): return route.fulfill(status=404,body='No directory listing on Pages')
    path=ROOT/name
    if path.is_file(): return route.fulfill(path=str(path))
    return route.fulfill(status=404,body='Missing static file')
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),
        args=['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--disable-dev-shm-usage'])
    page=browser.new_page(viewport={'width':1920,'height':1080},reduced_motion='reduce')
    page.route(HOST+'/**',handle)
    page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(HOST+PREFIX,wait_until='domcontentloaded')
    page.wait_for_url('**/web/',timeout=30000)
    page.wait_for_function("SolarGlobe.snapshot().ready && SolarGlobe.snapshot().published.length===17",timeout=90000)
    page.wait_for_function("document.querySelectorAll('#shading-ranks button').length===3",timeout=30000)
    page.locator('#atlas-twins').click()
    assert set(page.locator('.atlas-row').evaluate_all('rows=>rows.map(r=>r.dataset.twin)'))==set(IDS)
    page.wait_for_function('SolarGlobe.snapshot().rings===17 && SolarGlobe.snapshot().labels<=3',timeout=10000)
    # The HTML ring layer mounts only the currently-visible hemisphere; the
    # underlying Globe.gl ringsData includes all 17 around the globe.
    assert page.locator('.globe-base-ring').count()>0
    assert page.locator('.globe-marker').count()<=3
    assert not any(p.endswith(('_buildings.geojson','_irr.png','_splats.bin','/vendor/deck.gl.js','/vendor/maplibre-gl.js')) for p in requests)
    def displayed_number(selector):return int(page.locator(selector).inner_text().replace(',',''))
    assert displayed_number('#stat-energy')==round(sum(m['totals']['annual_mwh'] for m in metas.values()))
    assert displayed_number('#stat-homes')==round(sum(m['totals']['homes_powered'] for m in metas.values()))
    top=page.locator('#shading-ranks li button span').all_text_contents()
    assert top==[metas[cid]['name'] for cid in IDS[-1:-4:-1]],top
    page.locator('.atlas-row[data-twin="london"]').click()
    page.wait_for_function("SolarGlobe.snapshot().mode==='city' && SolarTwin.snapshot().city==='london'",timeout=90000)
    assert not page.locator('#map-error').is_visible()
    assert set(page.locator('#city-select option').evaluate_all('opts=>opts.map(o=>o.value)'))==set(IDS)
    assert page.locator('#gauss-link').get_attribute('href')=='gaussian/?city=london'
    page.goto(HOST+PREFIX+'pitch/#5',wait_until='domcontentloaded')
    page.wait_for_function("document.querySelectorAll('.city-row.loaded').length===17",timeout=30000)
    assert '17 / 17' in page.locator('#live-status').inner_text()
    assert set(page.locator('#city-results .city-row').evaluate_all('rows=>rows.map(r=>r.dataset.city)'))==set(IDS)
    assert PREFIX+'data/' not in requests,requests
    assert not errors,errors
    print('PASS simulated GitHub Pages: root redirect; 81 GHI cities, 17 rings and ≤3 labels; all 17 filtered/dropdown/pitch; exact aggregate and ranked districts; lazy downloads; no directory requests or console errors.')
    browser.close()
