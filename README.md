# SolarTwin

## 🌐 Live demo (GitHub Pages)

| | Link |
|---|---|
| **Main app** — globe → city twin → solar plan | [https://alanzhu2006.github.io/hackthon_sustainability/web/](https://alanzhu2006.github.io/hackthon_sustainability/web/) |
| **Real 3D capture** — CityGaussian 3DGS with live-sun relighting | [https://alanzhu2006.github.io/hackthon_sustainability/web/gaussian/](https://alanzhu2006.github.io/hackthon_sustainability/web/gaussian/) |
| **Pitch deck** — ← / → to navigate, F for fullscreen | [https://alanzhu2006.github.io/hackthon_sustainability/pitch/](https://alanzhu2006.github.io/hackthon_sustainability/pitch/) |
| **Demo film (90 s)** | [https://alanzhu2006.github.io/hackthon_sustainability/video/solartwin_demo.mp4](https://alanzhu2006.github.io/hackthon_sustainability/video/solartwin_demo.mp4) |

[![SolarTwin demo film](https://alanzhu2006.github.io/hackthon_sustainability/video/poster.jpg)](https://alanzhu2006.github.io/hackthon_sustainability/video/solartwin_demo.mp4)

**Every rooftop's true solar potential.**

SolarTwin is a shading-aware urban solar digital twin for residents, communities and city planners. It estimates rooftop photovoltaic generation from urban geometry and real hourly weather, then helps prioritise installations within a budget. It supports SDGs 7, 11 and 13.

## Run locally

From the repository root:

```bash
python3 -m http.server 8765
```

- [Solar planner and global atlas](http://127.0.0.1:8765/web/) — inspect buildings, set an investment budget and see a shortlist ranked by estimated simple payback.
- [Gaussian twin](http://127.0.0.1:8765/web/gaussian/) — view the real CityGaussian Sci-Art reconstruction and modelled sunlight exposure.
- [Pitch deck](http://127.0.0.1:8765/pitch/) — seven slides, **← / →** to navigate and **F** for fullscreen.

No web build step is required. Serve over HTTP; the app reads local data files.

## Shadows hide the real number

For the analysed New York Midtown district, ignoring shadows yields an estimated **258.5 GWh/year**; accounting for urban shading and low-yield roof area gives **138.2 GWh/year** (about **47% less**). The district metadata records 2,416 buildings and modelled full-district installation cost of $215,721,954. These are screening estimates, not measured generation or a selected-budget portfolio.

## From buildings to energy

```text
OSM buildings → 1 m DSM → horizon ray samples × 2025 weather → per-roof kWh, payback, CO₂
```

The published run covers **17 districts across six continents**, using a 1 m digital surface model, 96 azimuths × 143 distance samples, and 8,760 hourly direct/diffuse irradiance values from the 2025 Open-Meteo archive. The metadata records 1,234,559,040,000 nominal horizon ray samples in total and a mean runtime of 3.87 seconds per district on the CUDA run (one RTX 5090, cached inputs). The separate global atlas contains 81 locations.

The engine integrates direct light visible above the local horizon and diffuse light scaled by the sky-view factor. Per-building aggregation excludes low-yield roof pixels and estimates PV capacity, annual energy, installation cost, simple payback and avoided emissions. The planner greedily selects whole roofs by shortest payback that fit within the budget; it is not a globally optimal allocation solver.

Regenerate selected city results with NumPy, Requests, PyTorch, Pillow and cached or accessible OSM and Open-Meteo inputs:

```bash
ST_RES=1 ST_NAZ=96 ST_DEV=cuda python engine/solartwin.py nyc tokyo barcelona
python engine/world.py
```

Use `ST_DEV=cpu` for CPU execution (slower). Running the engine overwrites the corresponding generated city files.

## Lighting = energy

The real CityGaussian V1 UrbanScene3D Sci-Art checkpoint is pruned from 3,798,926 to 1,400,000 Gaussians. The Gaussian engine (`/home/alan/solartwin_gs/gs_solar.py`) estimates normals from the shortest Gaussian axis, ray-marches through voxel occupancy over 429 annual solar direction bins, and stores per-Gaussian sun-visibility bitmasks and normals for representative-day relighting. Both relighting and annual solar exposure reuse incident-light geometry.

The current prototype estimates irradiance density, not calibrated absolute watts per Gaussian. Next: separate albedo from lighting, estimate sky visibility, recover metric surface area and georeference the scene. Its current north direction is assumed.

Related work: [R3DG (ECCV 2024)](https://github.com/NJU-3DV/Relightable3DGaussian), [LumiGauss (WACV 2025)](https://openaccess.thecvf.com/content/WACV2025/html/Kaleta_LumiGauss_Relightable_Gaussian_Splatting_in_the_Wild_WACV_2025_paper.html), [ROS-GS](https://arxiv.org/abs/2509.11275), and [EOGS (CVPR 2025)](https://openaccess.thecvf.com/content/CVPR2025/html/Aira_Gaussian_Splatting_for_Efficient_Satellite_Image_Photogrammetry_CVPR_2025_paper.html) model lighting or shadows; they do not report solar energy yield.

## Data and assumptions

- `data/*_meta.json`: actual district totals, assumptions, engine configuration and runtime. The pitch's 17-district table is sorted by `totals.avg_shade_loss` (roof-area-weighted irradiance loss), distinct from the PV generation gap `1 − annual_mwh / unshaded_mwh`.
- `data/*_buildings.geojson`: per-building geometry and PV estimates; `data/*_irr.png`: modelled relative irradiance; `data/*_splats.bin`: DSM-derived point visualisation.
- `data/world.json`: global horizontal solar resource, not shaded rooftop PV production.
- `data/gs/sciart_meta.json`, `sciart_relight.json` and associated binary files: real Gaussian reconstruction, irradiance and relighting metadata.

The published PV model assumes horizontal roofs, 21% panel efficiency, 80% performance ratio, 60% usable roof fraction, 55% minimum relative yield, $1,500/kWp capex, $0.20/kWh electricity value and 0.4 kg CO₂/kWh displaced. Building heights may be inferred; fine structures, trees, roof tilt and reflected light are not resolved by the DSM. A single historical weather year and uniform economics do not guarantee future performance.

**Next + ask:** partner with a city or community to validate modelled output against real roofs, improve surface and lighting geometry, and deliver a locally calibrated investment shortlist.

Geometry: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Weather: [Open-Meteo](https://open-meteo.com/) historical archive.
