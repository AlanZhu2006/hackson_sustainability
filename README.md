# ☀ SolarTwin

**Every rooftop's true solar potential.**

SolarTwin is an urban solar-planning digital twin. It combines open building geometry with a full year of archived weather to estimate rooftop photovoltaic (PV) output after accounting for shadows from neighbouring buildings. Residents can inspect candidate roofs, while communities and city councils can compare potential installations and allocate an investment budget.

The hackathon prototype links a global solar atlas, neighbourhood-scale digital twins (New York Midtown, Tokyo Shinjuku and Barcelona Eixample), a per-roof irradiance view and a budget-constrained community solar planner. The pitch deck reads the engine's actual city summaries as they become available.

## Run locally

From the project root:

```bash
cd /home/alan/solartwin
```

### 1. Generate the digital twins

The engine requires Python with NumPy, Requests, PyTorch and Pillow, plus internet access to the OpenStreetMap Overpass and Open-Meteo archive APIs for uncached inputs.

```bash
CUDA_VISIBLE_DEVICES= python engine/solartwin.py nyc tokyo barcelona
```

Use the existing Python environment with these dependencies installed; if your environment exposes only `python3`, use that executable instead. The default engine runs on CPU and generates the three neighbourhoods sequentially. Input responses are cached under `engine/cache/` and the results are written under `data/`. Processing time depends on the hardware, roof density and availability of the upstream APIs.

The global atlas can be regenerated separately:

```bash
python engine/world.py
```

### 2. Open the app and pitch deck

From the project root, run:

```bash
python3 -m http.server 8765
```

- **[Interactive SolarTwin app](http://127.0.0.1:8765/web/)** — explore the globe, enter a city twin, inspect rooftops and adjust the investment budget. Use a modern WebGL2-capable browser.
- **[Pitch deck](http://127.0.0.1:8765/pitch/)** — use **← / →** to navigate and **F** to toggle fullscreen.

No web build step is needed. Serve the project over HTTP rather than opening the HTML files directly, so the browser can fetch the generated JSON and other assets. Missing city summaries are shown as pending in the pitch; the app's synthetic preview, if used, is not a measured result.

## How it works

1. **Buildings → digital surface model (DSM).** Fetch OpenStreetMap footprints via Overpass. Rasterize building heights onto a 2 m grid by default, using tagged height, height inferred from building levels, or a city-specific default. A context buffer includes neighbouring buildings outside the analysed window.
2. **DSM → rooftop horizons.** For each of 64 azimuths, march across the DSM at increasing distances and keep the greatest obstruction elevation angle at each pixel. At the default 2 m resolution, the code samples 71 distances per azimuth (nominal maximum range 600 m). These horizons are reused for the entire year.
3. **Hourly solar geometry and weather.** Use the Open-Meteo historical weather archive for 2025 (8,760 hours; labelled ERA5 in the engine metadata), including direct normal irradiance (DNI) and diffuse horizontal irradiance (DHI). Compute the sun's elevation and azimuth for each hour.
4. **Per-pixel irradiance.** Compare sun elevation with the interpolated horizon to determine direct-beam visibility. The horizontal direct component is `visible × DNI × sin(sun elevation)`; the diffuse component is `DHI × sky-view factor`, where the sky-view factor is the mean of the squared cosine of the horizon angles. Integrate the components over the year to obtain annual irradiance in kWh/m² (and monthly totals).
5. **Roof-level economics.** Aggregate roof pixels by building and exclude pixels yielding less than the minimum relative-yield threshold. Convert eligible area and annual irradiance into PV capacity (kWp), annual energy (MWh), installation cost, simple payback and estimated avoided CO₂.
6. **Community solar planner.** Rank installations by simple payback (shortest first) and greedily select whole roofs within the available budget, skipping those that do not fit. This is a practical ROI heuristic, not a proof of globally optimal allocation.

The engine also exports rooftop points with relative irradiance for a Gaussian-style digital twin view. This is a DSM-derived visualization, not a learned photogrammetric reconstruction.

The global atlas is separate from the roof model: `engine/world.py` aggregates the 2025 daily shortwave radiation archive into annual global horizontal irradiance (GHI), expressed in kWh/m²/year. GHI describes a location's incident solar resource, not shaded rooftop PV production.

## Model assumptions

These are the defaults in `engine/solartwin.py`. Each generated city metadata file records the assumptions used. The published three-city result snapshot below uses **1 m DSM resolution, 96 azimuths, 143 distance samples per azimuth and CUDA**, as recorded in each metadata file. The CPU command above uses the 2 m / 64 / 71 defaults; the engine supports overriding `ST_RES`, `ST_NAZ` and `ST_DEV`.

| Parameter | Default | Meaning |
| --- | ---: | --- |
| `panel_eff` | 0.21 | Panel conversion efficiency |
| `perf_ratio` (PR) | 0.8 | System performance ratio |
| `usable_frac` | 0.6 | Fraction of eligible roof area used for panels |
| Mounting | Flat / horizontal | No tilt or orientation optimisation |
| `min_rel_yield` | 0.55 | Minimum pixel yield relative to unshaded irradiance |
| `capex_per_kwp` | USD 1,500/kWp | Uniform assumed installation cost |
| `elec_price` | USD 0.20/kWh | Uniform assumed value of electricity |
| `grid_co2_kg_kwh` | 0.4 kg CO₂/kWh | Assumed displaced-grid emissions |
| `home_kwh` | 10,000 kWh/year | Assumed annual home electricity consumption |

Simple payback is installation cost divided by estimated annual electricity savings. Home equivalents and avoided emissions are derived estimates under these assumptions, not measured household demand or emissions reductions.

## Reading the results

The generated files in `data/` are the source of truth for the app and pitch:

| File | Contents |
| --- | --- |
| `world.json` | Global city GHI estimates and locations |
| `cities.json` | Index of completed city twins |
| `<city>_meta.json` | City totals, weather/resource summary, assumptions and actual engine configuration |
| `<city>_buildings.geojson` | Building polygons, PV potential, shading, payback, CO₂ and monthly generation |
| `<city>_irr.png` | Pixel-level relative-irradiance map |
| `<city>_splats.bin` | DSM-derived rooftop/ground points with relative irradiance |

The present `world.json` covers 81 city locations. Its highest GHI is Antofagasta (2,318 kWh/m²/year) and its lowest is Reykjavík (761 kWh/m²/year).

**Shading reality check:** compare each twin's `totals.annual_mwh` against `totals.unshaded_mwh`. The reduction, `1 − annual_mwh / unshaded_mwh`, includes both the shading-induced irradiance loss and the exclusion of low-yield roof pixels. It is distinct from `totals.avg_shade_loss`, which estimates the roof-area-weighted mean irradiance loss alone. The pitch loads these values at runtime so unfinished analyses never appear as invented results. The city totals refer only to each modelled neighbourhood, not the entire metropolitan area.

### Published result snapshot

Read from the three `*_meta.json` files on 6 December 2026; the deck refreshes from those files at runtime.

| Analysed district | Annual MWh | Home equivalents | tCO₂/year avoided | Naive MWh | PV gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| New York · Midtown | 138,174.3 | 13,817 | 55,270 | 258,459.3 | 46.5% |
| Tokyo · Shinjuku | 133,445.2 | 13,345 | 53,378 | 161,634.0 | 17.4% |
| Barcelona · Eixample | 248,811.3 | 24,881 | 99,525 | 276,801.5 | 10.1% |

## Limitations and next steps

- OpenStreetMap coverage and heights are incomplete; inferred/default heights and simplified footprints can produce inaccurate shadows.
- The DSM represents flat, horizontal roofs on level ground and does not model real roof pitch, orientation, trees, parapets, rooftop equipment or other obstructions. The fixed horizon range and finite context can miss distant obstacles.
- Archived weather for one year is not a long-term yield forecast or on-site measurement. The diffuse-light model assumes an isotropic sky and does not resolve reflected radiation.
- Fixed cost, electricity-price and grid-carbon assumptions do not represent local tariffs or marginal emissions. Results are for screening, not installation engineering or financial guarantees.
- The roadmap extends the DSM-derived view towards image-based geometry reconstruction ([CityGaussian V2, ICLR 2025](https://proceedings.iclr.cc/paper_files/paper/2025/hash/d218ec74edbfc494fa7d7a253951c603-Abstract-Conference.html)), mesh-aware shading, tilt/orientation-aware panel placement, local utility and grid-carbon APIs, and a city-council planning export.

## Sustainable development

SolarTwin is designed to support **SDG 7.2** (renewables in the energy mix), **SDG 11.6** (lower urban environmental impact) and **SDG 13.2** (climate measures in policy and planning). Using openly available building and weather data makes neighbourhood-scale screening portable to other cities: configure a new city in the engine, run the pipeline and review its results before making investment decisions.

Building geometry: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Weather and solar resource: [Open-Meteo](https://open-meteo.com/) historical weather archive.
