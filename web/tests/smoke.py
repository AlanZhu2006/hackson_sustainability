#!/usr/bin/env python3
"""Browser smoke test. Run from web/ with Playwright and a Chromium binary."""
from pathlib import Path
import argparse
import json
import time
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--url", default="http://localhost:8765/web/")
parser.add_argument("--width", type=int, default=1440)
parser.add_argument("--height", type=int, default=900)
parser.add_argument("--screenshot", default="screenshot.png")
parser.add_argument("--chromium", default=str(Path.home()/".cache/ms-playwright/chromium-1248/chrome-linux64/chrome"))
parser.add_argument("--quick", action="store_true")
parser.add_argument("--story", action="store_true", help="Run the entire guided tour")
parser.add_argument("--fixture", action="store_true", help="Route two schema fixtures inside the browser (no writes to data/)")
parser.add_argument("--picking", action="store_true", help="Verify hover and actual canvas click in the initial city")
args = parser.parse_args()

errors, warnings, failures = [], [], []
with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=args.chromium,
        headless=True,
        args=["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader",
              "--disable-dev-shm-usage", "--disable-background-networking"],
    )
    page=browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda msg: (errors if msg.type=="error" else warnings).append(msg.text)
            if msg.type in ("error","warning") else None)
    page.on("requestfailed", lambda req: failures.append((req.url, req.failure)))
    if args.fixture:
        from contract_fixture import install_fixture
        install_fixture(page)
    page.goto(args.url, wait_until="domcontentloaded", timeout=45000)
    page.locator("#globe-explore").click(timeout=90000)
    page.wait_for_function("window.SolarTwin?.snapshot().ready === true && SolarGlobe.snapshot().mode === 'city'", timeout=90000)
    page.wait_for_timeout(6000)
    state=page.evaluate("SolarTwin.snapshot()")
    assert state["hasMap"] and state["hasOverlay"] and not page.locator("#map-error").is_visible(), state
    assert state["buildings"]>0 and state["spent"]<=state["budget"]+0.01, state
    assert page.locator("#monthly-chart .bar").count()==12
    if args.fixture:
        assert not state["mock"] and state["buildings"]==30 and state["parts"]==31 and state["raster"],state
    elif not state["mock"]:
        meta_path=Path("../data")/(state["city"]+"_meta.json")
        geo_path=Path("../data")/(state["city"]+"_buildings.geojson")
        if meta_path.is_file() and geo_path.is_file():
            meta=json.loads(meta_path.read_text())
            geo=json.loads(geo_path.read_text())
            assert state["buildings"]==len(geo["features"]), (state["buildings"],len(geo["features"]))
            for k in ("annual_mwh","pv_kwp","capex_usd","homes_powered","co2_t"):
                assert abs(state["totals"][k]-meta["totals"][k])<1e-6,k
            print("REAL CONTRACT VERIFIED",state["city"],len(geo["features"]),flush=True)
    print("BASELINE",json.dumps(state,indent=2),flush=True)
    print("SIDEBAR", page.locator(".sidebar").evaluate("(el)=>({client:el.clientHeight,scroll:el.scrollHeight})"),flush=True)
    page.screenshot(path=args.screenshot, timeout=40000)
    if args.picking and args.width==1440 and args.height==900:
        for x,y in [(745,420),(690,370),(820,460),(920,340),(675,490),(850,540),(620,400),(960,500),(1000,460),(800,300),(790,590)]:
            page.mouse.move(x,y)
            page.wait_for_timeout(400)
            if page.locator("#tooltip").is_visible(): break
        assert page.locator("#tooltip").is_visible(),"No roof tooltip from pointer picking"
        assert "Annual energy" in page.locator("#tooltip").inner_text()
        page.mouse.click(x,y)
        page.wait_for_timeout(500)
        assert page.locator("#detail-card").is_visible(),"Click on 3D building did not open inspector"
        print("CANVAS PICKING",page.locator("#detail-title").inner_text(),flush=True)
        page.locator("#close-detail").click()
        page.mouse.move(15,80)
    if not args.quick:
        # Test selection invariants and the full planning slider.
        page.locator("#budget").evaluate("(el)=>{el.value=0;el.dispatchEvent(new Event('input',{bubbles:true}))}")
        page.wait_for_timeout(600)
        zero=page.evaluate("SolarTwin.snapshot()")
        assert zero["selected"]==0 and zero["spent"]==0, zero
        page.locator("#budget").evaluate("(el)=>{el.value=el.max;el.dispatchEvent(new Event('input',{bubbles:true}))}")
        page.wait_for_timeout(1000)
        full=page.evaluate("SolarTwin.snapshot()")
        assert full["selected"]>0 and full["spent"]<=full["budget"]+0.01, full
        print("BUDGET",zero["selected"],full["selected"],"full spent",full["spent"],flush=True)
        page.locator("#budget").evaluate("(el)=>{el.value=el.max*0.055;el.dispatchEvent(new Event('input',{bubbles:true}))}")
        # Date and time inputs must change solar geometry; keyboard plays/pauses.
        page.locator("#day-slider").evaluate("(el)=>{el.value=355;el.dispatchEvent(new Event('input',{bubbles:true}))}")
        page.locator("#time-slider").evaluate("(el)=>{el.value=720;el.dispatchEvent(new Event('input',{bubbles:true}))}")
        after=page.evaluate("SolarTwin.snapshot()")
        assert after["day"]==355 and after["minute"]==720 and after["sun"]!=state["sun"]
        page.locator("#play-btn").click()
        page.wait_for_timeout(1200)
        play=page.evaluate("SolarTwin.snapshot()")
        assert play["playing"] and play["minute"]!=after["minute"]
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("Space")
        page.wait_for_function("!SolarTwin.snapshot().playing",timeout=10000)
        print("SUN",after["sun"],"animated minute",play["minute"],flush=True)
        if page.locator("#heatmap-toggle").is_enabled():
            page.locator("#heatmap-toggle").uncheck()
            page.locator("#heatmap-toggle").check()
            page.locator("#raster-view").click()
            page.wait_for_function("SolarTwin.snapshot().rasterView && SolarTwin.snapshot().view.pitch < 1",timeout=15000)
            print("RASTER PREVIEW", page.locator("#heatmap-note").inner_text(),flush=True)
            page.locator("#raster-view").click()
            page.wait_for_function("!SolarTwin.snapshot().rasterView && SolarTwin.snapshot().view.pitch > 10",timeout=15000)
        page.locator(".rank-row").first.click()
        page.wait_for_timeout(2300)
        assert page.locator("#detail-card").is_visible()
        assert page.locator("#detail-yield").inner_text() not in ("","—")
        print("INSPECTOR",page.locator("#detail-title").inner_text(),flush=True)
        page.locator("#close-detail").click()
        assert page.locator("#leaderboard").is_visible()
        page.locator("#reset-view").click()
        page.wait_for_timeout(1700)
        page.locator("#story-btn").click()
        page.wait_for_function("SolarTwin.snapshot().story",timeout=10000)
        if args.story:
            page.wait_for_function("!SolarTwin.snapshot().story",timeout=40000)
        else:
            page.locator("#story-btn").click()
        assert not page.evaluate("SolarTwin.snapshot().story")
        # Verify city switching when more than one published city is present.
        options=page.locator("#city-select option").count()
        if options>1:
            old=page.evaluate("SolarTwin.snapshot().city")
            new=page.locator("#city-select option").nth(1).get_attribute("value")
            if new==old:new=page.locator("#city-select option").nth(0).get_attribute("value")
            page.locator("#city-select").select_option(new)
            page.wait_for_function("(city)=>SolarTwin.snapshot().city===city && SolarTwin.snapshot().ready",arg=new,timeout=90000)
            page.wait_for_timeout(3000)
            print("CITY SWITCH",old,"→",new,flush=True)
    print("CONSOLE ERRORS",errors,flush=True)
    print("CONSOLE WARNINGS",warnings[:10],flush=True)
    print("REQUEST FAILURES",failures[:10],flush=True)
    assert not errors, errors
    browser.close()
print("PASS", args.width, args.height, args.screenshot, flush=True)
