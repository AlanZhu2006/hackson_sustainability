#!/usr/bin/env python3
"""Read every currently published binary through the browser decoder.

Cross-check six sampled rows against Python's explicit little-endian decoder.
No writes to data/. Run from web/ with PYTHONPATH=.test-deps.
"""
import json
import struct
from math import isclose
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[3]
BASE='http://127.0.0.1:8765'
manifest=json.loads((ROOT/'data/cities.json').read_text())
errors=[]
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),headless=True)
    page=browser.new_page()
    page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.route('**/web/gaussian/tests/blank.html',lambda r:r.fulfill(content_type='text/html',body='<html><head><link rel="icon" href="data:,"></head><body></body></html>'))
    page.goto(BASE+'/web/gaussian/tests/blank.html')
    for item in manifest:
        cid=item['id'] if isinstance(item,dict) else item
        meta=json.loads((ROOT/f'data/{cid}_meta.json').read_text())
        n=meta['splat_count']
        indices=[0,1,n//4,n//2,3*n//4,n-1]
        actual=page.evaluate("""async ({id,indices}) => {
          const {loadCity}=await import('../city-data.js');
          const {data,meta,synthetic}=await loadCity(id,{fallback:false});
          let ground=0;for(let i=3;i<data.length;i+=4)if(data[i]===-1)ground++;
          return {count:data.length/4,format:meta.splat_format,synthetic,ground,rows:indices.map(i=>Array.from(data.subarray(i*4,i*4+4)))}
        }""",{'id':cid,'indices':indices})
        assert actual['count']==n and not actual['synthetic'],actual
        compact=meta['splat_format']=='int16x4-v2'
        rowfmt='<4h' if compact else '<4f'
        rowbytes=struct.calcsize(rowfmt)
        binary=ROOT/'data'/meta.get('splat_bin',f'{cid}_splats.bin')
        assert binary.stat().st_size==n*rowbytes
        with binary.open('rb') as f:
            for i,got in zip(indices,actual['rows']):
                f.seek(i*rowbytes)
                row=struct.unpack(rowfmt,f.read(rowbytes))
                expected=[v*meta['splat_scale'] for v in row[:3]]+[row[3]/10000] if compact else row
                assert all(isclose(a,b,rel_tol=1e-6,abs_tol=1e-6) for a,b in zip(got,expected)),(cid,i,got,expected)
        print(f'PASS {cid}: {n:,} {meta["splat_format"]} rows, {actual["ground"]:,} ground; six sampled rows match',flush=True)
    assert not errors,errors
    browser.close()
print(f'PASS {len(manifest)} published cloud contracts; zero console errors')
