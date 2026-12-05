#!/usr/bin/env python3
"""Real Sci-Art acceptance: four views, independent irradiance check and timing."""
import argparse
import hashlib
import json
import math
import struct
import time
from pathlib import Path

from playwright.sync_api import sync_playwright
from PIL import Image, ImageChops, ImageStat

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parents[1]
DATA = ROOT / "data/gs"
BROWSER = "/home/alan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
URL = "http://127.0.0.1:8765/web/gaussian/"

def reference(raw, meta, day, hour):
    """Independent double-precision implementation of the published 10-byte format."""
    sun = meta["days"][day]["hours"][hour-5]
    sx, sy, sz = sun["s"]
    dni, dhi = sun["dni"], sun["dhi"]
    bit = 1 << (hour-5)
    max_e, shadow, count = 0, 0, 0
    for row in struct.iter_unpack("<HHHbbbB", raw):
        nx, ny, nz = (v / 127 for v in row[3:6])
        direct = dni * bool(row[day] & bit) * max(0, nx*sx + ny*sy + nz*sz)
        e = direct + dhi * (1+ny)/2
        max_e = max(max_e, e)
        shadow += direct <= 0
        count += 1
    return {"sunElevation": sun["el"], "openRoof": dni*max(0,sy)+dhi,
            "shadowFraction": shadow/count, "energyMax": max_e}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--orbit", action="store_true", help="Exercise default orbit, then pause before screenshots")
    parser.add_argument("--timeout", type=int, default=240_000)
    parser.add_argument("--shots-only", action="store_true", help="Skip additional season/hour/play/caching checks")
    args = parser.parse_args()
    photo, solar = [DATA / f"sciart_{m}.splat" for m in ("photo", "solar")]
    meta = json.loads((DATA / "sciart_meta.json").read_text())
    relight = (DATA / "sciart_relight.bin").read_bytes()
    relight_meta = json.loads((DATA / "sciart_relight.json").read_text())
    count = meta["n_gaussians"]
    assert photo.stat().st_size == solar.stat().st_size == 32*count
    assert len(relight) == 10*count
    a, b = photo.read_bytes(), solar.read_bytes()
    assert all(a[i::32] == b[i::32] for i in [*range(24), *range(27,32)]), "Geometry/opacity differs"
    print("Real rows:", count, "photo SHA256:", hashlib.sha256(a).hexdigest(), flush=True)
    print("Annual SHA256:", hashlib.sha256(b).hexdigest(), "Relight SHA256:", hashlib.sha256(relight).hexdigest(), flush=True)
    del a,b
    refs = {(0,16): reference(relight, relight_meta, 0,16)}
    if not args.shots_only:
        refs[(0,12)] = reference(relight, relight_meta, 0,12)
        refs[(2,12)] = reference(relight, relight_meta, 2,12)
    print("Reference metrics:", refs, flush=True)
    errors, warnings, requests, timings = [], [], [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=BROWSER, headless=True, args=[
            "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
            "--disable-dev-shm-usage",
        ])
        page = browser.new_page(viewport={"width":1440,"height":900}, device_scale_factor=1,
                                reduced_motion="no-preference" if args.orbit else "reduce")
        page.set_default_timeout(args.timeout)
        page.on("console", lambda msg: (errors if msg.type=="error" else warnings if msg.type=="warning" else []).append(msg.text))
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda req: requests.append(req.url))
        def state():
            return page.evaluate("Object.assign({},document.body.dataset)")
        def ready(mode):
            page.wait_for_function("(m)=>document.body.dataset.state==='ready' && document.body.dataset.view===m && document.body.dataset.livePending==='false'", arg=mode)
        def capture(name):
            out = HERE / name
            page.screenshot(path=str(out), timeout=args.timeout, animations="disabled")
            print("Screenshot", out, flush=True)
            return Image.open(out).convert("RGB")
        def revision():
            return int(state().get("colorRevision", "0"))
        def wait_color(previous):
            page.wait_for_function("(r)=>+document.body.dataset.colorRevision>r && document.body.dataset.livePending==='false' && document.body.dataset.renderedRevision===document.body.dataset.colorRevision",arg=previous)
        def metrics(label, check=None):
            s=state()
            t={k:float(s[k]) for k in ("computeMs","uploadMs","colorMs","displayMs") if k in s}
            t["label"]=label
            timings.append(t)
            print("Timing",t,flush=True)
            assert t["colorMs"] < 120, ("CPU color preparation + texture submission exceeded 120 ms",t)
            if check:
                for k,v in refs[check].items():
                    assert math.isclose(float(s[k]),v,rel_tol=1e-6,abs_tol=1e-6), (k,s[k],v)
                print("Readout:",page.locator("#live-readout").inner_text(),flush=True)
            return s
        def compare(a,b,label,threshold=3):
            crop=(475,200,1365,805)
            diff=ImageStat.Stat(ImageChops.difference(a.crop(crop),b.crop(crop))).mean
            print(label,"mean abs RGB delta",[round(x,2) for x in diff],flush=True)
            assert max(diff)>threshold, (label,diff)
        t0=time.monotonic()
        page.goto(URL, wait_until="domcontentloaded")
        ready("photo")
        print("Photo ready seconds",round(time.monotonic()-t0,2),"color backend",state()["colorBackend"],"upload bytes",state()["colorBytes"],flush=True)
        assert state()["colorBackend"] == "compact-r32ui", state()
        assert f"{count:,} Gaussians" in page.locator("#subtitle").inner_text()
        assert 35 <= float(state()["cameraElevation"]) <= 45
        assert float(state()["pixelRatio"]) <= 1.75
        assert page.evaluate("crossOriginIsolated") is False
        assert page.locator("#viewer canvas").count()==1
        assert page.locator("#legend").is_hidden()
        assert not any("sciart_solar.splat" in u or "sciart_relight." in u for u in requests)
        assert page.locator("#orbit").get_attribute("aria-pressed")==str(args.orbit).lower()
        if args.orbit:
            page.locator("#orbit").click()
        photo_image=capture("screenshot.png")
        t=time.monotonic()
        page.locator("#solar").click()
        ready("solar")
        print("Annual ready seconds",round(time.monotonic()-t,2),flush=True)
        assert page.locator("#legend").is_visible()
        assert "% of open-sky sunlight" in page.locator("#legend-label").inner_text()
        annual_image=capture("screenshot-solar.png")
        compare(photo_image,annual_image,"Photo → annual")
        t=time.monotonic()
        page.locator("#live").click()
        ready("live")
        print("Live initial ready seconds",round(time.monotonic()-t,2),"decode ms",state()["relightDecodeMs"],flush=True)
        assert state()["day"]=="0" and state()["hour"]=="16" and state()["rendering"]=="relit"
        assert page.locator("#hour-value").inner_text()=="16:00"
        assert page.locator("#legend").is_hidden()
        metrics("Jun 21 16:00 · relit",(0,16))
        live_image=capture("screenshot-live.png")
        compare(photo_image,live_image,"Photo → relit",threshold=1)
        previous=revision()
        page.locator("#energy").click()
        wait_color(previous)
        assert page.locator("#legend").is_visible()
        assert "W/m²" in page.locator("#legend-label").inner_text()
        metrics("Jun 21 16:00 · energy",(0,16))
        energy_image=capture("screenshot-energy.png")
        compare(live_image,energy_image,"Relit → energy")
        if not args.shots_only:
            previous=revision()
            page.locator("#hour").fill("12")
            wait_color(previous)
            assert state()["hour"]=="12"
            metrics("Jun 21 12:00 · energy",(0,12))
            previous=revision()
            page.locator("#day-2").click()
            wait_color(previous)
            assert state()["day"]=="2"
            metrics("Dec 21 12:00 · energy",(2,12))
            assert page.locator("#day-2").get_attribute("aria-pressed")=="true"
            previous=revision()
            page.locator("#play").click()
            page.wait_for_function("document.body.dataset.hour==='13'")
            page.locator("#play").click()
            wait_color(previous)
            assert page.locator("#play").get_attribute("aria-pressed")=="false"
            metrics("Dec 21 13:00 · played")
            page.locator("#photo").click()
            ready("photo")
            page.locator("#live").click()
            ready("live")
            assert page.locator("#live-controls").is_visible()
        for name in ("sciart_photo.splat","sciart_solar.splat","sciart_relight.json","sciart_relight.bin"):
            assert sum(name in u for u in requests)==1,(name,requests)
        print("Warnings:",warnings,flush=True)
        print("Console / page errors:",errors,flush=True)
        assert not errors,errors
        browser.close()
    print("PASS. Color CPU + upload submission ms:",[(t["label"],round(t.get("colorMs",0),2)) for t in timings],flush=True)

if __name__=="__main__":
    main()
