#!/usr/bin/env python3
"""Headless Chromium smoke test for the standalone Gaussian Twin.

Run from the repository root with the static server listening on port 8765:
    python3 web/gaussian/smoke.py --screenshot

The test uses the locally installed Playwright package and browser, if needed.
The real-data fixture is served by Playwright interception only (no data files
are written). It exercises the exact binary format and live-data UI.
"""
import argparse
import os
from pathlib import Path
import struct
import sys

HERE = Path(__file__).resolve().parent
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sys.path.insert(0, str(HERE.parent / '.test-deps'))
    from playwright.sync_api import sync_playwright


def browser_path():
    if os.environ.get('GAUSSIAN_CHROMIUM'):
        return os.environ['GAUSSIAN_CHROMIUM']
    for root in (Path.home() / '.cache/ms-playwright', Path('/home/asus/.cache/ms-playwright')):
        try:
            candidates = sorted(root.glob('chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'), reverse=True)
            for candidate in candidates:
                if os.access(candidate, os.X_OK):
                    return str(candidate)
        except PermissionError:
            pass
    return None


def monitor(page):
    errors = []
    page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))
    page.on('console', lambda msg: errors.append(f'console error: {msg.text}') if msg.type == 'error' else None)
    return errors


def wait_ready(page):
    page.wait_for_function("document.documentElement.dataset.ready === 'true'", timeout=60000)
    assert page.locator('#scene canvas').count() == 1, 'Expected a WebGL canvas'
    assert page.locator('#splat-count').inner_text().endswith(' splats')
    assert not page.locator('#error-screen').is_visible()
    assert page.locator('#legend-unit').inner_text() == 'kWh/m²/yr'


def test_live_fixture(browser, base, *, partial_first=False):
    # Metadata and a small square cloud in the actual little-endian format.
    page = browser.new_page(viewport={'width': 1000, 'height': 680}, reduced_motion='reduce')
    errors = monitor(page)
    rows = [(x*3, y*3, 20+(x%3)*15, .35+(x%4)*.2) for x in range(30) for y in range(30)]
    rows += [(x*3, y*3, 0, -1) for x in range(-6, 36) for y in range(-6, 36) if x < 0 or y < 0 or x >= 30 or y >= 30]
    payload = b''.join(struct.pack('<4f', *row) for row in rows)
    meta = {'id':'testmetro','name':'Contract Metro','splat_count':len(rows),'splat_bin':'testmetro_splats.bin',
            'splat_res_m':3,'unshaded_kwh_m2_year':1250,'totals':{'annual_mwh':2468,'homes_powered':192,'co2_t':987,'pv_kwp':1320,'avg_shade_loss':.24},
            'engine':{'n_azimuth':36,'hours':8760}}
    page.route('**/data/', lambda route: route.fulfill(status=200, content_type='text/html', body='<title>Directory listing for /data/</title><a href="cities.json">cities.json</a><a href="testmetro_meta.json">testmetro_meta.json</a><a href="testmetro_splats.bin">testmetro_splats.bin</a>'))
    page.route('**/data/cities.json', lambda route: route.fulfill(json=[{'id':'testmetro','name':'Contract Metro'}]))
    page.route('**/data/testmetro_meta.json', lambda route: route.fulfill(json=meta))
    state = {'partial':partial_first}
    page.route('**/data/testmetro_splats.bin', lambda route: route.fulfill(status=200, content_type='application/octet-stream', body=payload[:-16] if state['partial'] else payload))
    page.goto(f'{base}/web/gaussian/?city=testmetro', wait_until='domcontentloaded')
    wait_ready(page)
    if partial_first:
        assert page.locator('html').get_attribute('data-source') == 'synthetic'
        assert page.locator('#preview-alert').is_visible()
        state['partial'] = False
        page.locator('#retry-model').click()
        page.wait_for_function("document.documentElement.dataset.source === 'real'", timeout=60000)
    assert page.locator('html').get_attribute('data-source') == 'real'
    assert page.locator('#city-name').inner_text() == 'Contract Metro'
    assert page.locator('#splat-count').inner_text() == f'{len(rows):,} splats'
    assert page.locator('#energy-value').inner_text() == '2.5'
    assert page.locator('#energy-unit').inner_text() == 'GWh'
    assert page.locator('#homes-value').inner_text() == '192'
    assert page.locator('#co2-value').inner_text() == '987'
    assert page.locator('#shade-value').inner_text() == '24%'
    assert page.locator('#legend-ticks span').last.inner_text() == '1,500'
    assert page.locator('#render-caption').inner_text() == 'each colored by ray-traced annual sunlight'
    assert not page.locator('#preview-alert').is_visible()
    assert not errors, '\n'.join(errors)
    label = 'partial-file fallback → live hot-swap' if partial_first else 'real binary contract'
    print(f'PASS {label}: {len(rows):,} splats, exact KPIs and legend, zero console errors', flush=True)
    page.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', default='http://127.0.0.1:8765')
    parser.add_argument('--city', default='nyc')
    parser.add_argument('--screenshot', action='store_true')
    parser.add_argument('--fixture-only', action='store_true')
    parser.add_argument('--width', type=int, default=1440)
    parser.add_argument('--height', type=int, default=900)
    parser.add_argument('--require-real', action='store_true', help='Fail if the requested district falls back to synthetic data')
    args = parser.parse_args()
    with sync_playwright() as p:
        options = dict(headless=True, args=['--enable-unsafe-swiftshader','--use-angle=swiftshader','--no-sandbox'])
        path = browser_path()
        if path:
            options['executable_path'] = path
        browser = p.chromium.launch(**options)
        try:
            if not args.fixture_only:
                # Reduced-motion mode is deterministic and confirms the viewer
                # does not force the reveal/orbit on accessibility-conscious users.
                page = browser.new_page(viewport={'width':args.width,'height':args.height}, device_scale_factor=1,
                                        reduced_motion='no-preference' if args.screenshot else 'reduce')
                errors = monitor(page)
                page.goto(f'{args.base}/web/gaussian/?city={args.city}', wait_until='domcontentloaded')
                wait_ready(page)
                source = page.locator('html').get_attribute('data-source')
                if args.require_real: assert source=='real',source
                assert page.locator('#preview-alert').is_visible() == (source == 'synthetic')
                print(f'PASS city load ({source}): {page.locator("#splat-count").inner_text()}', flush=True)
                if args.screenshot:
                    page.wait_for_timeout(5000)
                    if page.locator('#orbit-toggle').get_attribute('aria-pressed') == 'true':
                        page.locator('#orbit-toggle').click()
                    page.screenshot(path=str(HERE / 'screenshot.png'), timeout=120000)
                    print('PASS cinematic screenshot: screenshot.png', flush=True)
                # Shade filter reacts and the height mode removes the solar filter.
                page.locator('#shade-threshold').evaluate("el => {el.value='0.72';el.dispatchEvent(new Event('input',{bubbles:true}))}")
                assert page.locator('#threshold-value').inner_text() == '72%'
                page.locator('#height-mode').click()
                assert page.locator('#height-mode').get_attribute('aria-pressed') == 'true'
                assert page.locator('#shade-threshold').is_disabled()
                assert page.locator('#legend-unit').inner_text() == 'metres'
                page.locator('#solar-mode').click()
                assert page.locator('#solar-mode').get_attribute('aria-pressed') == 'true'
                assert page.locator('#shade-threshold').is_enabled()
                assert page.locator('#threshold-value').inner_text() == '72%'
                page.locator('#shade-threshold').evaluate("el => {el.value='0';el.dispatchEvent(new Event('input',{bubbles:true}))}")
                before = page.locator('#orbit-toggle').get_attribute('aria-pressed')
                page.locator('#orbit-toggle').click()
                assert page.locator('#orbit-toggle').get_attribute('aria-pressed') != before
                page.locator('#reset-camera').click()
                assert page.locator('.back-link').get_attribute('href') == '../index.html'
                # Dragging the canvas interrupts auto orbit instead of fighting the user.
                page.mouse.move(790, 420)
                page.mouse.down()
                page.mouse.move(860, 435, steps=4)
                page.mouse.up()
                assert page.locator('#orbit-toggle').get_attribute('aria-pressed') == 'false'
                page.set_viewport_size({'width':390,'height':844})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                assert page.locator('#legend-unit').is_visible()
                assert not errors, '\n'.join(errors)
                print('PASS threshold, mode switching, orbit, reset, drag, responsive viewport; zero console errors', flush=True)
                page.close()
            test_live_fixture(browser, args.base)
            test_live_fixture(browser, args.base, partial_first=True)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
