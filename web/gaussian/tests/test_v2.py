#!/usr/bin/env python3
"""Exercise the actual browser loader with an on-disk compact binary fixture.

Run from web/: PYTHONPATH=.test-deps python3 gaussian/tests/test_v2.py
"""
import json
from pathlib import Path
from math import isclose
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
META = json.loads((HERE/'v2_fixture.json').read_text())
ROWS = (HERE/'v2_fixture.bin').read_bytes()
BASE = 'http://127.0.0.1:8765'
errors = []
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),
        args=['--enable-unsafe-swiftshader','--use-angle=swiftshader'])
    page = browser.new_page()
    page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    page.on('pageerror',lambda e:errors.append(str(e)))
    # A same-origin blank document avoids initializing the 3D viewers.
    page.route('**/web/gaussian/tests/blank.html',lambda r:r.fulfill(content_type='text/html',body='<html><head><link rel="icon" href="data:,"></head><body></body></html>'))
    page.route('**/data/',lambda r:r.fulfill(content_type='text/html',body='<title>Directory listing for /data/</title><a href="fixture-v2_meta.json">metadata</a><a href="fixture-v2_splats.bin">binary</a>'))
    page.route('**/data/fixture-v2_meta.json',lambda r:r.fulfill(json=META))
    page.route('**/data/fixture-v2_splats.bin',lambda r:r.fulfill(content_type='application/octet-stream',body=ROWS))
    page.goto(BASE+'/web/gaussian/tests/blank.html')
    result=page.evaluate("""async () => {
      const {loadCity,unpackRows}=await import('../city-data.js');
      const city=await loadCity('fixture-v2',{fallback:false});
      const bytes=await (await fetch('v2_fixture.bin')).arrayBuffer();
      const rejected=[];
      for(const args of [[bytes.slice(0,-1),4,'int16x4-v2',.1],[bytes,5,'int16x4-v2',.1],[bytes,4,'int16x4-v2',0],[bytes,4,'wrong',.1]]){
        try{unpackRows(...args);rejected.push(false)}catch(_){rejected.push(true)}
      }
      const legacy=unpackRows(new Float32Array([1,2,3,.75,4,5,0,-1]).buffer,2,'float32 x4');
      return {rows:Array.from(city.data),synthetic:city.synthetic,rejected,legacy:Array.from(legacy)};
    }""")
    expected=[v for row in META['expected'] for v in row]
    assert not result['synthetic']
    assert len(result['rows'])==len(expected)
    assert all(isclose(a,b,rel_tol=1e-6,abs_tol=1e-6) for a,b in zip(result['rows'],expected)),result
    assert result['rejected']==[True]*4,result
    assert result['legacy']==[1,2,3,.75,4,5,0,-1],result
    assert not errors,errors
    browser.close()
print('PASS int16x4-v2: signed little-endian coordinates, scale, ground, irradiance, legacy float32, invalid rows and count; zero console errors')
