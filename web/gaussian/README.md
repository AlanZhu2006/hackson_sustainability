# Gaussian Twin — SolarTwin standalone demo

An entirely local Three.js r160 rooftop radiance cloud. No web APIs, CDN requests,
or build step are needed at runtime.

## Open

Serve the repository root (not `web/gaussian` itself):

```bash
cd /home/alan/solartwin
python3 -m http.server 8765 --bind 127.0.0.1
```

Visit **http://127.0.0.1:8765/web/gaussian/?city=nyc**. Select other published
cities with the `city` URL parameter or the city menu. Drag to orbit, scroll to
zoom, right-drag to pan. The camera starts with a short cinematic orbit and the
cloud rises out of the ground. Pause, reset, adjust the shade threshold, or
switch to Height view at any time. Reduced-motion preferences are respected.

## Data

The viewer reads `../../data/<id>_meta.json` and its `splat_bin` filename. Each
binary row uses either the legacy four little-endian float32 values
`(east_m, north_m, height_m, relative_irradiance)` (16 bytes per row), or
`int16x4-v2` (8 bytes per row). For v2, the first three signed integers are
multiplied by metadata `splat_scale` (0.1 m), and the fourth is divided by
10,000. Ground is encoded as −10,000 in v2 and −1 in float32. The loader
checks row count, length, and finite values before rendering. Solar color uses
the five-stop plasma ramp over relative irradiance **0–1.2**, with the legend
converted to kWh/m²/yr using the metadata's unshaded annual irradiation.

If the binary or metadata does not exist yet, a deterministic 564,480-point
illustrative city is shown, with explicitly labeled synthetic KPIs and color.
The Retry control and an automatic 30-second check replace it when a complete
real dataset is published. `cities.json` supplies the city menu.

This is a Gaussian-*style* point visualization of solar irradiance, not a
trained photometric 3D Gaussian Splatting reconstruction. Its neutral blue-gray
facade hints are derived from rooftop boundaries, not solar energy measurements.
The original irradiance values remain unmodified.

## Verify

With the server running:

```bash
python3 web/gaussian/smoke.py --screenshot
```

The smoke test verifies the live or fallback scene, threshold, solar/height
modes, camera interaction, viewport resizing, and a synthetic real-format HTTP
fixture with known binary values and metadata. It also intentionally serves an
incomplete binary, checks the synthetic fallback, and verifies the Retry
hot-swap to a complete cloud. It saves the cinematic desktop frame to
`screenshot.png`; it does not change any data or the main SolarTwin app.

The shipped screenshot uses the published NYC ray-traced dataset (900,000
source splats), not the synthetic preview. NYC, Tokyo, and Barcelona were all
validated and loaded in Chromium with the real published binary files.

Compact-format browser fixture: from `web/`, run `PYTHONPATH=.test-deps python3 gaussian/tests/test_v2.py`.
