#!/usr/bin/env python3
"""Headless browser checks of globe landing, search, flight and return."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
p=argparse.ArgumentParser()
p.add_argument('--width',type=int,default=1920)
p.add_argument('--height',type=int,default=1080)
p.add_argument('--prefix',default='screenshot')
p.add_argument('--fixture',action='store_true')
p.add_argument('--story',action='store_true')
p.add_argument('--picking',action='store_true',help='Click actual 3D point and ring coordinates')
p.add_argument('--all-twins',action='store_true',help='Verify every published twin opens the correct city')
p.add_argument('--navigation',action='store_true',help='Check canvas drag and zoom')
args=p.parse_args()
errors=[]; warnings=[]; failed=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),headless=True,args=['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--disable-dev-shm-usage','--disable-background-networking'])
    page=browser.new_page(viewport={'width':args.width,'height':args.height},device_scale_factor=1)
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.on('console',lambda msg:(errors if msg.type=='error' else warnings).append(msg.text) if msg.type in ('warning','error') else None)
    page.on('requestfailed',lambda r:failed.append((r.url,r.failure)))
    if args.fixture:
        from contract_fixture import install_fixture
        install_fixture(page)
    page.goto('http://localhost:8765/web/',wait_until='domcontentloaded',timeout=45000)
    page.wait_for_function('window.SolarGlobe?.snapshot().ready',timeout=90000)
    page.wait_for_function("!document.getElementById('globe-sun-label').hidden",timeout=30000)
    page.wait_for_timeout(3000)
    assert page.locator('#atlas-sheet-toggle').get_attribute('aria-expanded')=='false'
    assert not page.locator('#atlas-sheet-content').is_visible()
    assert page.locator('#globe-back').get_attribute('aria-current')=='step'
    assert page.locator('#shading-check, .globe-stats').count()==0
    print('GLOBE',page.evaluate('SolarGlobe.snapshot()'),flush=True)
    page.screenshot(path=args.prefix+'-globe.png',timeout=60000)
    if args.navigation:
        page.locator('#globe-rotate').click()
        before=page.evaluate('SolarGlobe.snapshot().view')
        page.mouse.move(args.width*.65,args.height*.45)
        page.mouse.down()
        page.mouse.move(args.width*.75,args.height*.48,steps=8)
        page.mouse.up()
        page.wait_for_timeout(1500)
        after=page.evaluate('SolarGlobe.snapshot().view')
        assert abs(after['lng']-before['lng'])+abs(after['lat']-before['lat'])>2,(before,after)
        page.mouse.move(args.width*.65,args.height*.45)
        page.mouse.wheel(0,-260)
        page.wait_for_timeout(1200)
        zoomed=page.evaluate('SolarGlobe.snapshot().view')
        assert zoomed['altitude']<after['altitude'],(after,zoomed)
        print('DRAG + ZOOM PASS',flush=True)
        page.locator('#globe-reset').click()
        page.wait_for_timeout(1400)
    page.locator('#atlas-sheet-toggle').click()
    published=page.evaluate('SolarGlobe.snapshot().published')
    assert set(published).issubset(page.locator('.atlas-row').evaluate_all('rows=>rows.map(r=>r.dataset.twin)'))
    page.locator('#globe-search').fill('not-a-city')
    assert page.locator('.atlas-empty').is_visible()
    page.locator('#globe-search').fill('New York')
    assert page.locator('#globe-city-list .atlas-row').count()==1
    if args.picking:
        page.locator('#globe-reset').click()
        page.locator('#globe-rotate').click()
        page.wait_for_function("Math.abs(SolarGlobe.snapshot().view.altitude-1.64)<.01 && Math.abs(SolarGlobe.snapshot().view.lng+51)<1",timeout=30000)
        expected=page.locator('#globe-city-list .atlas-row[data-twin="nyc"] .atlas-val').text_content()
        page.locator('#atlas-sheet-toggle').click()
        tip=''
        for frac in [.85,.65,.5,.3,.15]:
            pos=page.evaluate("f=>SolarGlobe.pointScreen('New York', f)",frac)
            page.mouse.move(pos['x'],pos['y'])
            page.wait_for_timeout(900)
            tip=page.locator('.scene-tooltip').inner_text()
            if 'New York' in tip and expected in tip:break
        assert 'New York' in tip and expected in tip,tip
        print('POINT TOOLTIP',tip,flush=True)
        page.mouse.click(pos['x'],pos['y'])
    else:
        page.locator('#globe-city-list .atlas-row[data-twin="nyc"]').click()
    page.wait_for_function('SolarGlobe.snapshot().mode==="city" && SolarTwin.snapshot().ready',timeout=90000)
    page.wait_for_timeout(4000)
    print('TWIN',page.evaluate('SolarTwin.snapshot()'),flush=True)
    assert page.locator('#globe-back').is_visible()
    state=page.evaluate('SolarTwin.snapshot()')
    assert state['buildings']>0
    if not args.fixture and not state['mock']:
        meta=json.loads((Path('../data')/(state['city']+'_meta.json')).read_text())
        assert state['city']=='nyc' and state['buildings']==meta['totals']['n_buildings'],state
        for key in ['annual_mwh','pv_kwp','homes_powered','co2_t']:
            assert abs(state['totals'][key]-meta['totals'][key])<1e-6,key
        print('NYC REAL CONTRACT VERIFIED',flush=True)
    assert not page.locator('#map-error').is_visible()
    page.screenshot(path=args.prefix+'-twin.png',timeout=60000)
    page.keyboard.press('g')
    page.wait_for_function('SolarGlobe.snapshot().mode==="globe"')
    page.wait_for_timeout(1000)
    assert page.evaluate('SolarGlobe.snapshot().rotating')
    if args.picking:
        page.locator('#globe-rotate').click()
        pos=page.evaluate("SolarGlobe.pointScreen('New York', 0, 0, 3.8)")
        page.mouse.click(pos['x'],pos['y'])
        page.wait_for_function('SolarGlobe.snapshot().mode==="city"',timeout=90000)
        print('RING TAP → NYC',flush=True)
        page.locator('#globe-back').click()
        page.wait_for_function('SolarGlobe.snapshot().mode==="globe"')
        page.wait_for_timeout(1000)
    page.locator('#atlas-sheet-toggle').click()
    page.locator('#globe-search').fill('')
    assert page.locator('#globe-city-list .atlas-row').count()>=1
    if args.fixture or args.all_twins:
        candidates=page.evaluate('SolarGlobe.snapshot().published')
        for cid in [c for c in candidates if c!='nyc']:
            page.locator(f'#globe-city-list .atlas-row[data-twin="{cid}"]').click()
            page.wait_for_function("(cid)=>SolarGlobe.snapshot().mode==='city' && SolarTwin.snapshot().city===cid",arg=cid,timeout=90000)
            state=page.evaluate('SolarTwin.snapshot()')
            assert not state['mock'] and state['buildings']>0,state
            if not args.fixture:
                meta=json.loads((Path('../data')/(cid+'_meta.json')).read_text())
                assert state['buildings']==meta['totals']['n_buildings'],state
            print('TWIN VERIFIED',cid,state['buildings'],flush=True)
            page.locator('#globe-back').click()
            page.wait_for_function('SolarGlobe.snapshot().mode==="globe"')
            page.wait_for_timeout(1000)
            page.locator('#atlas-sheet-toggle').click()
    if args.story:
        page.locator('#story-btn').click()
        assert page.evaluate('SolarGlobe.snapshot().beat')==1
        page.wait_for_function('SolarGlobe.snapshot().mode==="city" && SolarTwin.snapshot().story',timeout=90000)
        page.wait_for_function('!SolarTwin.snapshot().story',timeout=60000)
        assert page.evaluate('SolarGlobe.snapshot().beat')==3
        print('STORY COMPLETE 1 → 2 → 3',flush=True)
    print('ERRORS',errors,flush=True)
    print('WARNINGS',warnings[:10],flush=True)
    print('FAILED REQUESTS',failed[:10],flush=True)
    assert not errors,errors
    browser.close()
print('PASS',args.width,args.height,flush=True)
