# SolarTwin — Investor product film

A deterministic 90-second Canvas2D film, rasterized at 1920 × 1080, 30 fps. All city, Earth, and Gaussian-reconstruction imagery comes from actual Playwright browser captures of the running SolarTwin application. On-screen metrics come from the application's captured UI/metadata or the supplied project facts. The soundtrack is an original 48 kHz stereo additive synthesis.

## Deliverables

- `solartwin_demo.mp4` — 90 seconds, H.264 CRF 18 / yuv420p, AAC 192 kb/s, faststart.
- `preview.mp4` — six-second highlights reel, no GIF.
- `poster.jpg` — 1920 × 1080 end-card still.
- `storyboard.json` — exact nine-beat timeline and source notes.
- `film.html` — deterministic Canvas2D compositor; `window.renderAt(tSeconds)` and `window.renderBatch(first,count,fps,quality)`.
- `capture.py` — genuine capture pipeline (NYC hour sweep, plan budget states, globe, districts, Gaussian photo/annual/live).
- `music.py`, `soundtrack.wav` — original pad score; loudness normalized to approximately −16 LUFS.
- `render.py`, `build.sh`, `finish.sh`, `verify.py` — complete reproducible pipeline.
- `captures-final/` — refreshed browser frames and metadata; preliminary captures remain in their separate directories, never overwritten by the refreshed set.
- `verification.json` — decoded frame count and ffprobe format/stream verification.

## Rebuild

Run from this directory:

```bash
./build.sh               # render from the refreshed captures, make preview/poster, verify
./build.sh --capture     # capture both app surfaces again first
```

The running app is served at `http://127.0.0.1:8765/`; the film is at `/video/film.html`. The build uses system Python with Playwright from `web/.test-deps`, pinned Chromium, and the available NumPy environment at `/home/asus/miniconda3/bin/python`. `MUSIC_PYTHON` can override the latter. `CAPTURE_DIR` and `FALLBACK_DIR` select capture sets. All project writes are confined to `video/`.

For a single browser sample pass:

```bash
PYTHONPATH=../web/.test-deps python3 render.py --samples --captures captures-final --fallback captures-final
```

When `window.ready` resolves, evaluate `renderAt(56)` to inspect the annual sunlight shot. Each frame is rendered from its numeric timestamp rather than real-time app animation.

## Data and credits

- NYC annual modeled yield: `../data/nyc_meta.json` (`unshaded_mwh=258459.3`, `annual_mwh=138174.3`, rounded reduction 47%).
- Plan metric values: `captures-final/manifest-main.json` contains the UI strings and full actual application state at each budget.
- Gaussian source: UrbanScene3D Sci-Art / CityGaussian (Liu et al., ECCV 2024); `../data/gs/sciart_meta.json`. The source scene's north direction is assumed, not georeferenced, as documented by the app.
- Globe imagery: NASA Blue Marble. City imagery: Esri, Maxar, Earthstar Geographics; building geometries: OpenStreetMap contributors.
- Motion is deliberately still-based under software WebGL. Inter-frame crossfades and Ken Burns camera moves are compositing, not a claim of additional physically simulated data.

The final capture audit (`capture_audit.json`) confirms 12 NYC shadow hours, four actual budget states, nine real city captures, four Gaussian photo stills, five live-hour states, and the instantaneous-power view. `capture_status.json` records that both UI-polish completion signals were present before the final main-app capture. `qa_contact.jpg` is a contact sheet decoded from the finished MP4.
