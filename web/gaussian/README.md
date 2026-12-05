# Sci-Art campus · real 3D Gaussian splatting + live solar relighting

A static WebGL 2 viewer of CityGaussian (ECCV 2024), UrbanScene3D Sci-Art, using vendored GaussianSplats3D 0.4.7 and Three.js 0.160.1 (MIT licenses in `vendor/`). No procedural buildings, point sprites, placeholders, or runtime CDN dependencies. The page works on ordinary GitHub Pages without COOP/COEP headers.

## Data contract

All paths are relative to this directory, under `../../data/gs/`:

- `sciart_photo.splat`, `sciart_solar.splat`: 32-byte standard antimatter15 records, float32 XYZ and linear XYZ scales, uint8 RGBA and normalized WXYZ quaternion. The two assets have identical geometry and opacity, with different RGB.
- `sciart_meta.json`: reconstruction and annual solar metadata. The real binary record count is used in the interface and checked against this file by the tests.
- `sciart_relight.bin`: exactly 10 bytes per Gaussian, in photo-file order: three little-endian uint16 visibility masks (Jun 21, Mar 20, Dec 21), three int8 normals divided by 127, uint8 padding.
- `sciart_relight.json`: date/hour table, sun vector, DNI and DHI in W/m² (2025 month-hour means, UTC+8). Scene convention: Y up, X east assumed, −Z north assumed.

Photo loads first. Annual sunlight and the relight assets are fetched only the first time their respective mode is selected. All color changes preserve Gaussian centers, anisotropic covariances, opacity, depth-sorted alpha compositing, and the camera. The supplied data is read-only.

## Live sun

For each selected date and hour, use bit `hour - 5` of the chosen day's mask. The instantaneous plane-of-surface irradiance is

```
E = DNI * vis * max(0, dot(n, s)) + DHI * (1 + n.y) / 2
```

- **Energy:** plasma(E / 1000), clamped to [0,1], using the 256-entry Matplotlib plasma table (`plasma.js`, CC0 colormap).
- **Relit photo:** component-wise photo RGB × (0.35 + 0.65 E / E_max). E_max is the largest E among the actual Gaussians at that hour; when E_max = 0, use the 35% ambient floor. This is an exposure visualization, not a new photometric reconstruction.
- **Readout:** elevation from the supplied metadata; open roof energy = DNI × max(0,s.y) + DHI; shadow fraction = count of Gaussians with no positive direct term divided by the Gaussian count (including occluded, back-facing and no-DNI surfaces). It is not a roof-area-weighted fraction.
- Play advances one hour every 700 ms when a frame is ready; it pauses on mode change or when the tab is hidden.

`relight.js` decodes per-Gaussian normals and visibility into contiguous typed arrays once, reuses energy/color scratch buffers, computes plasma alongside E, and caches both encodings for the selected hour. `color-buffer.js` supplies a compact R32UI color-only data texture to the existing Gaussian material using exact integer texel indices. The original packed center/color texture continues to provide geometry and opacity. Every color update uses an in-place contiguous copy and texSubImage2D, approximately 5.6 MB rather than the 22.4 MB interleaved RGBA32UI upload. There is a native interleaved texture fallback if the pinned upstream shader contract changes.

## Camera and design

Initial camera position [560,650,600], look-at [0,0,0], Y up, 38.4° aerial elevation. The compact left panel follows `design/DESIGN.md`; on phones the panel is scrollable below the view. Pixel ratio capped at 1.75 desktop / 1.25 mobile. Orbit starts slowly unless reduced motion is requested; drag/scroll pauses it. Render loops skip hidden tabs and avoid queueing multiple outstanding draws.

## Real-data acceptance

Serve the repository root at http://127.0.0.1:8765 (e.g. `python3 -m http.server 8765 --bind 127.0.0.1`).

```sh
PYTHONPATH=/home/alan/solartwin/web/.test-deps PYTHONDONTWRITEBYTECODE=1 \
  python3 web/gaussian/tests/verify.py
```

Use `--orbit` to check the default orbit before pausing it for screenshots, or `--shots-only` for the four capture views alone. Tests validate actual file counts, identical geometry/opacity, independent all-Gaussian irradiance statistics, rendered color differences, lazy requests, mode/hour/date/play controls and console errors. The four screenshots are saved in this directory: `screenshot.png`, `screenshot-solar.png`, `screenshot-live.png` (Jun 21 16:00 relit), `screenshot-energy.png` (same hour, energy).

The timing test distinguishes CPU preparation plus texture submission from actual draw completion (GPU fence); hardware display latency is not inferred from the CPU measurement. SwiftShader is a software GPU and is slow at this full 1.4M-splat scene size. Geographic north is assumed, and the irradiance represents 2025 monthly/hourly means rather than a real-time forecast.

### Acceptance results (2026-12-06, regenerated real data)

- Photo and annual: 1,400,000 rows and 44,800,000 bytes each; geometry/opacity byte-identical. Relight: 14,000,000 bytes, same row count.
- Jun 21 16:00: elevation 40.94°, open horizontal roof 461.073 W/m², direct-free Gaussian fraction 46.7446%, max surface irradiance 568.702 W/m². Independent Python calculation agrees with the live UI.
- Final desktop SwiftShader test: zero console/page errors and zero warnings. Color preparation + texture submission: initial relit **44.9 ms**, same-hour Energy toggle **0.7 ms**, Jun noon **19.1 ms**, Dec noon **16.3 ms**, playback step **37.8 ms**. Full draw completion under software WebGL was approximately 14–18 s; a hardware WebGL context was not available to this workstation account, so hardware end-to-end latency is unverified.
- The compact color plane was A/B tested against the native interleaved texture path. All pixels in the full visible scene region (x=406…1439, y=0…899) matched exactly for all four modes.
- `tests/benchmark_relight.py`: all 48 dates/hours, both encodings independently checked against real sampled rows. CPU generation + staging of both modes: median 26.15 ms, max 31.8 ms; energy-only median 17.9 ms, max 19.2 ms. One-time decode/photocolor extraction: 22 ms.
- `tests/check_mobile_orbit.py`: real-data 390×844 mobile viewport at deviceScaleFactor=3 capped to 1.25; automatic orbit moved the camera 4.12 units, then paused. Relit-photo 16:00 → 09:00 hour change: 37.90 ms CPU + texture submission, zero console/page errors.
