#!/usr/bin/env python3
"""Phone-size touch, atlas and twin-drawer verification (no data writes)."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
BASE='http://127.0.0.1:8765'
errors=[]
requests=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),
       headless=True,args=['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--disable-dev-shm-usage'])
    context=browser.new_context(viewport={'width':390,'height':844},device_scale_factor=1,is_mobile=True,has_touch=True,reduced_motion='reduce')
    page=context.new_page()
    page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:requests.append(r.url))
    page.goto(BASE+'/web/',wait_until='domcontentloaded')
    page.wait_for_function('SolarGlobe.snapshot().ready && SolarGlobe.snapshot().real && SolarGlobe.snapshot().published.length > 0',timeout=90000)
    page.wait_for_function("document.querySelector('#stat-energy').textContent!=='—' && document.querySelector('#shading-ranks button')",timeout=30000)
    assert not any(url.endswith(('_buildings.geojson','_irr.png','_splats.bin','/vendor/deck.gl.js','/vendor/maplibre-gl.js')) for url in requests),requests
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert page.locator('#atlas-sheet-toggle').get_attribute('aria-expanded')=='false'
    assert not page.locator('#atlas-sheet-content').is_visible()
    assert page.locator('#shading-check').is_visible()
    page.screenshot(path=str(ROOT/'screenshot-mobile.png'),timeout=60000)
    initial=page.evaluate('SolarGlobe.snapshot().view')
    cdp=context.new_cdp_session(page)
    def touch(kind,points):
        cdp.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':points})
    touch('touchStart',[{'x':175,'y':420}])
    for i in range(1,7):
        touch('touchMove',[{'x':175+i*12,'y':420+i*3}])
        page.wait_for_timeout(65)
    touch('touchEnd',[])
    page.wait_for_timeout(900)
    after=page.evaluate('SolarGlobe.snapshot().view')
    assert abs(after['lng']-initial['lng'])+abs(after['lat']-initial['lat'])>2,(initial,after)
    page.locator('#atlas-sheet-toggle').tap()
    assert page.locator('#atlas-sheet-content').is_visible()
    page.locator('#atlas-twins').tap()
    published=page.evaluate('SolarGlobe.snapshot().published')
    visible_ids=page.locator('#globe-city-list .atlas-row').evaluate_all("rows=>rows.map(r=>r.dataset.twin)")
    assert set(published).issubset(visible_ids),(published,visible_ids)
    page.locator('#globe-search').fill('New York')
    page.locator('#globe-city-list [data-twin="nyc"]').tap()
    page.wait_for_function("SolarGlobe.snapshot().mode==='city' && SolarTwin.snapshot().ready",timeout=90000)
    page.wait_for_timeout(1500)
    assert not page.locator('#map-error').is_visible()
    assert page.locator('#city-select').is_visible()
    assert set(published).issubset(page.locator('#city-select option').evaluate_all('opts=>opts.map(o=>o.value)'))
    assert page.locator('#energy-value').is_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not page.locator('.planner-block').is_visible()
    page.screenshot(path=str(ROOT/'tests/mobile-twin.png'),timeout=60000)
    page.locator('#city-sheet-toggle').tap()
    assert page.locator('.planner-block').is_visible()
    assert page.locator('#city-sheet-toggle').get_attribute('aria-expanded')=='true'
    page.locator('#tools-sheet-toggle').tap()
    assert page.locator('.solar-dock').is_visible()
    assert page.locator('#city-tools').is_visible()
    assert not page.locator('#city-sidebar').is_visible()
    page.locator('#tools-sheet-toggle').tap()
    assert page.locator('#city-sidebar').is_visible()
    assert page.locator('#gauss-link').get_attribute('href')=='gaussian/?city=nyc'
    page.locator('#globe-back').tap()
    page.wait_for_function("SolarGlobe.snapshot().mode==='globe'")
    assert not errors,errors
    print(f'PASS mobile 390x844: {len(published)} published twins, touch drag, atlas sheet, KPI/planner and tools drawers, lazy city fetches, zero console errors')
    browser.close()
