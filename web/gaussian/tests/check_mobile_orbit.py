#!/usr/bin/env python3
"""Real-data mobile DPR/viewport, default orbit, and a relit-photo hour change."""
from pathlib import Path
import json,math,time
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[3]
HERE=Path(__file__).resolve().parents[1]
URL="http://127.0.0.1:8765/web/gaussian/"
BROWSER="/home/alan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
meta=json.loads((ROOT/"data/gs/sciart_relight.json").read_text())
errors=[]
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=BROWSER,headless=True,args=[
        "--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--disable-dev-shm-usage"])
    page=browser.new_page(viewport={"width":390,"height":844},device_scale_factor=3,
                          is_mobile=True,has_touch=True,reduced_motion="no-preference")
    page.set_default_timeout(240000)
    # Read-only test hook for the actual camera; served only in this test.
    src=(HERE/"app.js").read_text()+"\nwindow.__testCamera=()=>viewer.camera.position.toArray();\n"
    page.route("**/web/gaussian/app.js",lambda r:r.fulfill(status=200,content_type="text/javascript",body=src))
    page.on("console",lambda m: errors.append(m.text) if m.type=="error" else None)
    page.on("pageerror",lambda e: errors.append(str(e)))
    page.goto(URL,wait_until="domcontentloaded")
    page.wait_for_function("document.body.dataset.state==='ready'")
    state=page.evaluate("Object.assign({},document.body.dataset)")
    assert float(state["pixelRatio"])==1.25,state
    assert 35<=float(state["cameraElevation"])<=45,state
    assert page.locator("#orbit").get_attribute("aria-pressed")=="true"
    initial=page.evaluate("window.__testCamera()")
    page.wait_for_function("p=>window.__testCamera().some((v,i)=>Math.abs(v-p[i])>.1)",arg=initial)
    moved=page.evaluate("window.__testCamera()")
    print("Mobile DPR cap:",state["pixelRatio"],"default orbit moved camera",round(math.dist(initial,moved),2),"units",flush=True)
    page.locator("#orbit").click()
    page.locator("#live").click()
    page.wait_for_function("document.body.dataset.view==='live' && document.body.dataset.state==='ready' && document.body.dataset.livePending==='false'")
    assert page.locator("#relit").get_attribute("aria-pressed")=="true"
    previous=int(page.evaluate("document.body.dataset.colorRevision"))
    page.locator("#hour").fill("9")
    page.wait_for_function("r=>+document.body.dataset.colorRevision>r && document.body.dataset.livePending==='false'",arg=previous)
    s=page.evaluate("Object.assign({},document.body.dataset)")
    expected=meta["days"][0]["hours"][4]
    assert s["hour"]=="9" and s["rendering"]=="relit"
    assert math.isclose(float(s["openRoof"]),expected["dni"]*max(0,expected["s"][1])+expected["dhi"],rel_tol=1e-6)
    assert float(s["colorMs"])<120,s
    print("Mobile relit hour change 16→09:",s["colorMs"],"ms CPU+submission; readout:",page.locator("#live-readout").inner_text(),flush=True)
    print("Mobile console errors:",errors,flush=True)
    assert not errors,errors
    browser.close()
print("PASS")
