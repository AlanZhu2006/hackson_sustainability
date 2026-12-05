# SolarTwin — global solar atlas & urban digital twins

Run from the project root:

```sh
cd /home/alan/solartwin
python3 -m http.server 8765
```

Open **http://127.0.0.1:8765/web/** in a modern, WebGL2-capable browser. No build step.

For GitHub Pages, publish the repository root. The root `index.html` redirects
to `web/` (with links to the atlas, Gaussian viewer and pitch); `.nojekyll`
preserves static assets. All application data and vendor paths resolve within
the repository subpath, e.g. `/hackthon_sustainability/web/`.

## Explore the globe

- Drag the rotating Earth; scroll or use +/− to zoom. Pause rotation or reset the view using the lower controls.
- Color and height of the glowing columns encode annual global horizontal irradiance (GHI, kWh/m²/year), **not** the shaded rooftop yield. Hover to see GHI and estimated annual PV yield per kWp.
- Search or rank cities by solar resource. Filter to Digital twins; glowing golden rings identify every twin location, with at most three persistent city labels and detailed hover tooltips. Click a twin to descend into its 3D city. Other cities show a resource card.
- The Earth uses locally stored Blue Marble, topology, night-light and star textures. A day/night shader estimates the current solar terminator from UTC and blends the night-light texture, refreshing every minute.
- Choose **Story mode** for the featured-city guided tour (NYC when published). Press **G** or **Globe** to return to the atlas.

## City digital twin

- On phones, open the collapsible atlas sheet, then use the bottom KPI/overview and roof-tools drawers in the twin. Drag the globe with one finger.
- Drag/scroll the map; right-drag to rotate/tilt. Click a roof or Top 10 ranking; use Inspect raster for a top-down preview.
- Drag date/time sliders or press Space to animate the sun; local time uses each city's fixed UTC offset. Annual energy totals remain fixed.
- Move the investment slider to greedily select whole rooftops by rank. Green rooftops show the current plan.

## Data and offline behavior

- `../data/world.json`: 2025 annual city resource records with name, country, lat, lon, GHI, PV estimate, and twin ID.
- `../data/cities.json`, `<id>_meta.json`, `<id>_buildings.geojson`, optional irradiance PNG: published city models. The atlas refreshes data every 25 seconds; it never substitutes NYC geometry for a different city. The shading card ranks published districts by naive/unshaded to modeled annual PV ratio. The bottom strip sums modeled MWh/year and homes equivalents across those districts (not entire cities). Only small metadata files are loaded on the globe; geometry, raster and heavy map libraries load on demand.
- While the world file is missing, the atlas has a clearly labeled illustrative fallback. While NYC files are missing, the dashboard shows the existing deterministic, explicitly labeled synthetic Manhattan preview. Unpublished twin locations show a publishing/coming-soon card. Published data takes priority automatically.
- All globe assets and UMD libraries are local (`vendor/globe.gl.min.js` 2.33.0, `deck.gl.js` 9.4.2, `maplibre-gl.js` 4.7.1, and Inter). Globe imagery is the Three Globe example Blue Marble/topology/night-light/star textures. Satellite basemap tiles in the city dashboard still use the existing Esri network source; the 3D building model does not depend on these tiles.

## Browser verification

```sh
cd web
PYTHONPATH=.test-deps python3 tests/globe_smoke.py --width 1920 --height 1080 --picking
PYTHONPATH=.test-deps python3 tests/globe_smoke.py --width 1440 --height 900 --prefix screenshot-1440 --navigation --all-twins --story
PYTHONPATH=.test-deps python3 tests/smoke.py --width 1920 --height 1080
PYTHONPATH=.test-deps python3 tests/mobile_smoke.py
PYTHONPATH=.test-deps python3 tests/pages_readiness.py
PYTHONPATH=.test-deps python3 gaussian/tests/test_v2.py
```

Screenshots: `screenshot-globe.png`, `screenshot-twin.png`, `screenshot-mobile.png` and the 1440×900 equivalents. The Pages test simulates the repository subpath with 17 published cities and no directory listing. The fixture test routes separate temporary city-contract data in-browser without writing to `data/`.
