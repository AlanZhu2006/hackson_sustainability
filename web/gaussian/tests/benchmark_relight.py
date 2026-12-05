#!/usr/bin/env python3
"""Measure all 48 real hour selections, and independently check sampled RGB values."""
import json
import math
import struct
from pathlib import Path
from statistics import median
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[3]
DATA=ROOT/"data/gs"
HERE=Path(__file__).resolve().parents[1]
URL="http://127.0.0.1:8765/web/gaussian/"
BROWSER="/home/alan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"

with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=BROWSER,headless=True,args=["--disable-dev-shm-usage"])
    page=browser.new_page()
    # Same-origin page without starting the GPU viewer.
    page.goto(URL+"relight.js")
    result=page.evaluate("""async () => {
      const {RelightData,photoRGB}=await import('./relight.js');
      const {PLASMA}=await import('./plasma.js');
      const [photo,bin,meta]=await Promise.all([
        fetch('../../data/gs/sciart_photo.splat').then(r=>r.arrayBuffer()),
        fetch('../../data/gs/sciart_relight.bin').then(r=>r.arrayBuffer()),
        fetch('../../data/gs/sciart_relight.json').then(r=>r.json())
      ]);
      const t0=performance.now();
      const r=new RelightData(meta,new Uint8Array(bin),photoRGB(new Uint8Array(photo)));
      const decodeMs=performance.now()-t0;
      const stage=new Uint32Array(Math.ceil(r.n/4096)*4096);
      const samples=[0,13,1009,100000,800001,r.n-1];
      const rows=[];
      for (let d=0;d<3;d++) for (let h=5;h<=20;h++) {
        let t=performance.now();
        const energy=r.compute(d,h,'energy');
        stage.set(energy.colors);
        const energyMs=performance.now()-t;
        t=performance.now();
        const relit=r.compute(d,h,'relit');
        stage.set(relit.colors);
        const relitMs=performance.now()-t;
        rows.push({d,h,energyMs,relitMs,max:relit.stats.maximum,
            energy:samples.map(i=>energy.colors[i]), relit:samples.map(i=>relit.colors[i])});
      }
      return {decodeMs,rows,samples,plasma:Array.from(PLASMA)};
    }""")
    browser.close()

photo=(DATA/"sciart_photo.splat").read_bytes()
bin=(DATA/"sciart_relight.bin").read_bytes()
meta=json.loads((DATA/"sciart_relight.json").read_text())
for row in result["rows"]:
    h=meta["days"][row["d"]]["hours"][row["h"]-5]
    for j,i in enumerate(result["samples"]):
        fields=struct.unpack_from("<HHHbbbB",bin,i*10)
        n=[x/127 for x in fields[3:6]]
        vis=bool(fields[row["d"]] & (1<<(row["h"]-5)))
        e=h["dni"]*vis*max(0,sum(x*y for x,y in zip(n,h["s"])))+h["dhi"]*(1+n[1])/2
        plasma=result["plasma"][min(255,max(0,int(e*0.256)))]
        assert row["energy"][j]==plasma, (row["d"],row["h"],i,e,row["energy"][j],plasma)
        factor=.35+.65*(e/row["max"] if row["max"]>0 else 0)
        expected=sum(int(photo[i*32+24+k]*factor+.5)<<(8*k) for k in range(3))
        actual=row["relit"][j]
        # A Float32 energy scratch can move a half-way RGB rounding by one DN.
        assert all(abs(((expected>>(8*k))&255)-((actual>>(8*k))&255))<=1 for k in range(3)), (row,i)
# Each measurement includes generating that hour's E+energy colors from scratch
# and staging them, plus the separately cached relit encoding.
combined=[r["energyMs"]+r["relitMs"] for r in result["rows"]]
print("All 48 date/hour combinations; both RGB encodings independently checked on",len(result["samples"]),"real rows each.")
print("One-time decode/photocolor extraction ms:",round(result["decodeMs"],2))
print("CPU generate + stage both modes, median/max ms:",round(median(combined),2),round(max(combined),2))
print("Energy mode median/max ms:",round(median(r["energyMs"] for r in result["rows"]),2),round(max(r["energyMs"] for r in result["rows"]),2))
