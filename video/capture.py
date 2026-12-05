#!/usr/bin/env python3
"""Real browser capture only. Re-run: PYTHONPATH=../web/.test-deps python3 capture.py --out captures."""
import argparse, json, os, time, sys
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parent
BASE='http://127.0.0.1:8765'
CHROME='/home/alan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'
FLAGS=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--disable-dev-shm-usage','--no-sandbox','--disable-background-timer-throttling']
p=argparse.ArgumentParser();p.add_argument('--out',default='captures');p.add_argument('--part',choices=['all','main','gs'],default='all');p.add_argument('--quick',action='store_true');p.add_argument('--cinematic',action='store_true',help='Hide dashboard chrome in additional visual captures; keep real plan UI and metadata');a=p.parse_args();out=ROOT/a.out;out.mkdir(parents=True,exist_ok=True)
manifest={}; start=time.monotonic()
def p2(n):return f'{n:02}'
def log(*x): print(f'[{time.monotonic()-start:6.1f}s]',*x,flush=True)
def shot(page,name,extra=None):
    page.screenshot(path=str(out/(name+'.jpg')),type='jpeg',quality=95,timeout=120000,animations='disabled')
    manifest[name]=extra or {}; log(name,manifest[name]); (out/f'manifest-{a.part}.json').write_text(json.dumps(manifest,indent=2))
def wait(page,expr,timeout=180000): page.wait_for_function(expr,timeout=timeout,polling=250)
def input_(page,id,value): page.evaluate('([id,v])=>{let e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event("input",{bubbles:true}))}',[id,value])
def main(page):
    page.goto(BASE+'/web/',wait_until='domcontentloaded',timeout=120000)
    wait(page,'window.SolarGlobe?.snapshot().ready'); page.wait_for_timeout(3000)
    # Several genuine rotating Earth stills. A slow cinematic pan is done in film.html.
    if a.cinematic:
        # Hide interface chrome only in the capture browser. No application files are edited.
        style=page.add_style_tag(content='.header,.globe-intro,.globe-atlas,.globe-bottom,.globe-credit,.globe-info{visibility:hidden!important}')
        page.wait_for_timeout(500)
        # Move the real globe a few degrees per still, minimizing crossfade ghosting.
        for i in range(9):
            if i:
                page.mouse.move(1100,435);page.mouse.down();page.mouse.move(1085,435,steps=3);page.mouse.up();page.mouse.move(645,40);page.wait_for_timeout(450)
            shot(page,f'globe_{i:02}',page.evaluate('SolarGlobe.snapshot()'))
        style.evaluate('(e)=>e.remove()')
    else:
        for i in range(6 if not a.quick else 4):
            shot(page,f'globe_{i:02}',page.evaluate('SolarGlobe.snapshot()'));page.wait_for_timeout(900)
    # Fly through the actual app and wait for an actual published model, never the fallback.
    page.locator('#globe-explore').click(timeout=30000)
    wait(page,"SolarTwin.snapshot().ready && !SolarTwin.snapshot().mock && SolarTwin.snapshot().city==='nyc' && SolarGlobe.snapshot().mode==='city'")
    page.wait_for_timeout(2500)
    if a.cinematic:
        input_(page,'time-slider',420);page.wait_for_timeout(900);shot(page,'nyc_app',page.evaluate('SolarTwin.snapshot()'))
        style=page.add_style_tag(content='.header,.sidebar,.solar-dock,.map-tools,.map-credit,.notice,.tooltip{visibility:hidden!important}')
    for h in range(7,19):
        input_(page,'time-slider',60*h)
        wait(page,f"SolarTwin.snapshot().minute==={60*h} && document.getElementById('time-label').textContent.includes('{h:02}:00')")
        page.wait_for_timeout(800);shot(page,('clean_shadow_' if a.cinematic else 'shadow_')+p2(h),page.evaluate('SolarTwin.snapshot()'))
    if a.cinematic: style.evaluate('(e)=>e.remove()')
    page.locator('#step-plan').click();wait(page,'SolarTwin.snapshot().beat===3');page.wait_for_timeout(1000)
    maxbudget=page.locator('#budget').evaluate('(e)=>Number(e.max)')
    for i,frac in enumerate([.08,.16,.32,.55]):
        input_(page,'budget',round(maxbudget*frac)); page.wait_for_timeout(1400)
        shot(page,f'plan_{i:02}',page.evaluate("({state:SolarTwin.snapshot(),ui:Object.fromEntries(['budget-label','selected-count','plan-energy','plan-homes','plan-payback'].map(id=>[id,document.getElementById(id).innerText]))})"))
    page.locator('#step-shadows').click();page.wait_for_timeout(600)
    for city in ['nyc','tokyo','barcelona','dubai','nairobi','saopaulo','sydney','shanghai','london']:
        if city!='nyc': page.locator('#city-select').select_option(city,timeout=30000)
        wait(page,f"SolarTwin.snapshot().ready && SolarTwin.snapshot().city==='{city}' && !SolarTwin.snapshot().mock")
        input_(page,'time-slider',780);page.wait_for_timeout(1700)
        if a.cinematic:
            style=page.add_style_tag(content='.header,.sidebar,.solar-dock,.map-tools,.map-credit,.notice,.tooltip{visibility:hidden!important}')
            shot(page,'clean_city_'+city,page.evaluate('SolarTwin.snapshot()'));style.evaluate('(e)=>e.remove()')
        else:shot(page,'city_'+city,page.evaluate('SolarTwin.snapshot()'))

def gs(page):
    page.goto(BASE+'/web/gaussian/',wait_until='domcontentloaded',timeout=120000)
    wait(page,"!document.getElementById('photo').disabled && document.body.dataset.view==='photo' && document.getElementById('loading').hidden",240000)
    page.wait_for_timeout(1800)
    if a.cinematic:
        # Pause auto orbit and use real OrbitControls for several deliberate viewpoints.
        if page.locator('#orbit').get_attribute('aria-pressed')=='true':page.locator('#orbit').click()
        page.wait_for_timeout(800)
        for i in range(3 if a.quick else 4):
            if i:
                page.mouse.move(1115,425);page.mouse.down();page.mouse.move(1155,425,steps=4);page.mouse.up();page.mouse.move(465,80);page.wait_for_timeout(1400)
            shot(page,f'gs_photo_{i:02}',page.evaluate('({...document.body.dataset})'))
    else:
        for i in range(5 if not a.quick else 3):
            shot(page,f'gs_photo_{i:02}',page.evaluate('({...document.body.dataset})'));page.wait_for_timeout(1500)
    # Pause so that photo, annual and hourly results remain camera aligned.
    if page.locator('#orbit').get_attribute('aria-pressed')=='true':page.locator('#orbit').click()
    page.wait_for_timeout(1200);shot(page,'gs_photo_match',page.evaluate('({...document.body.dataset})'))
    page.locator('#solar').click();wait(page,"document.body.dataset.view==='solar' && document.getElementById('loading').hidden",240000)
    page.wait_for_timeout(1400);shot(page,'gs_solar_00',page.evaluate('({...document.body.dataset})'))
    if not page.locator('#live').count(): return
    page.locator('#live').click();wait(page,"document.body.dataset.view==='live' && document.getElementById('loading').hidden && document.body.dataset.livePending==='false'",240000)
    for hour in ([7,10,13,16,18] if a.quick else [7,9,11,13,15,17,18]):
        revision=int(page.evaluate('document.body.dataset.colorRevision||0'))
        input_(page,'hour',hour);page.wait_for_timeout(500)
        wait(page,f"Number(document.body.dataset.colorRevision)>{revision} && document.body.dataset.livePending==='false' && document.body.dataset.renderedRevision===document.body.dataset.colorRevision",120000);page.wait_for_timeout(400)
        shot(page,f'gs_live_{hour:02}',page.evaluate('({...document.body.dataset,readout:document.getElementById("live-readout").innerText})'))
    if a.cinematic and page.locator('#energy').count():
        input_(page,'hour',13);revision=int(page.evaluate('document.body.dataset.colorRevision||0'))
        page.locator('#energy').click();wait(page,f"Number(document.body.dataset.colorRevision)>{revision} && document.body.dataset.livePending==='false' && document.body.dataset.renderedRevision===document.body.dataset.colorRevision",120000)
        shot(page,'gs_energy_13',page.evaluate('({...document.body.dataset,readout:document.getElementById("live-readout").innerText})'))

with sync_playwright() as pw:
    for part,fn in [('main',main),('gs',gs)]:
        if a.part not in ['all',part]:continue
        browser=pw.chromium.launch(executable_path=CHROME,headless=True,args=FLAGS)
        page=browser.new_page(viewport={'width':1600,'height':900},device_scale_factor=1,reduced_motion='reduce' if a.cinematic and part=='gs' else 'no-preference')
        page.on('pageerror',lambda e:log('js error',str(e)[:300]))
        try: fn(page)
        except Exception as e: log(part,'FAILED:',repr(e));raise
        finally: browser.close()
