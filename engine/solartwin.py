"""SolarTwin engine: OSM buildings + real hourly weather -> 1 m DSM -> GPU horizon ray-marching
-> per-rooftop annual irradiance with true shading -> PV potential per building.

usage: python solartwin.py <city_id>
"""
import json, math, os, sys, time, re
import numpy as np, requests, torch
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache")
os.makedirs(OUT, exist_ok=True); os.makedirs(CACHE, exist_ok=True)

CITIES = {
    "nyc": dict(name="New York · Midtown", country="USA", lon=-73.9840, lat=40.7540, half=850, tz=-5, default_h=14.0, bearing=-29),
    "tokyo": dict(name="Tokyo · Shinjuku", country="Japan", lon=139.6930, lat=35.6905, half=850, tz=9, default_h=12.0, bearing=-15),
    "barcelona": dict(name="Barcelona · Eixample", country="Spain", lon=2.1640, lat=41.3915, half=850, tz=1, default_h=18.0, bearing=45),
    "london": dict(name="London · City of London", country="UK", lon=-0.0850, lat=51.5145, half=850, tz=0, default_h=18.0, bearing=-20),
    "paris": dict(name="Paris · La Défense", country="France", lon=2.2380, lat=48.8920, half=850, tz=1, default_h=20.0, bearing=-30),
    "shanghai": dict(name="Shanghai · Lujiazui", country="China", lon=121.5020, lat=31.2370, half=850, tz=8, default_h=24.0, bearing=-20),
    "hongkong": dict(name="Hong Kong · Central", country="China", lon=114.1580, lat=22.2810, half=850, tz=8, default_h=30.0, bearing=-15),
    "singapore": dict(name="Singapore · CBD", country="Singapore", lon=103.8510, lat=1.2830, half=850, tz=8, default_h=20.0, bearing=-25),
    "dubai": dict(name="Dubai · Downtown", country="UAE", lon=55.2744, lat=25.1972, half=850, tz=4, default_h=15.0, bearing=-35),
    "delhi": dict(name="Delhi · Connaught Place", country="India", lon=77.2167, lat=28.6315, half=850, tz=5.5, default_h=12.0, bearing=-20),
    "nairobi": dict(name="Nairobi · CBD", country="Kenya", lon=36.8172, lat=-1.2864, half=850, tz=3, default_h=14.0, bearing=-20),
    "saopaulo": dict(name="São Paulo · Paulista", country="Brazil", lon=-46.6559, lat=-23.5614, half=850, tz=-3, default_h=25.0, bearing=-40),
    "mexicocity": dict(name="Mexico City · Reforma", country="Mexico", lon=-99.1676, lat=19.4270, half=850, tz=-6, default_h=15.0, bearing=-30),
    "sydney": dict(name="Sydney · CBD", country="Australia", lon=151.2093, lat=-33.8688, half=850, tz=10, default_h=20.0, bearing=-20),
    "chicago": dict(name="Chicago · The Loop", country="USA", lon=-87.6290, lat=41.8810, half=850, tz=-6, default_h=20.0, bearing=-20),
    "cairo": dict(name="Cairo · Downtown", country="Egypt", lon=31.2357, lat=30.0444, half=850, tz=2, default_h=18.0, bearing=-20),
    "lagos": dict(name="Lagos · Victoria Island", country="Nigeria", lon=3.4219, lat=6.4281, half=850, tz=1, default_h=12.0, bearing=-20),
}
A = dict(panel_eff=0.21, usable_frac=0.6, perf_ratio=0.8, capex_per_kwp=1500, elec_price=0.2,
         grid_co2_kg_kwh=0.4, home_kwh=10000, min_rel_yield=0.55)
RES = float(os.environ.get("ST_RES", "2.0"))  # metres per DSM pixel
N_AZ = int(os.environ.get("ST_NAZ", "64"))          # horizon azimuth directions
DEV = os.environ.get("ST_DEV", "cpu")
torch.set_num_threads(28)


def log(*a):
    print(f"[{time.strftime('%H:%M:%S')}]", *a, flush=True)


# ---------------------------------------------------------------- data fetch
def fetch_osm(c, bbox):
    w, s, e, n = bbox
    path = os.path.join(CACHE, f"osm_{c}.json")
    if os.path.exists(path):
        return json.load(open(path))
    q = f"""[out:json][timeout:120];
(way["building"]({s},{w},{n},{e}); relation["building"]["type"="multipolygon"]({s},{w},{n},{e}););
out geom;"""
    for url in ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
                "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]:
        try:
            r = requests.post(url, data={"data": q}, timeout=180, headers={"User-Agent": "solartwin-hackathon"})
            if r.status_code == 200:
                d = r.json(); json.dump(d, open(path, "w")); return d
            log("overpass", url, r.status_code)
        except Exception as ex:
            log("overpass fail", url, ex)
    raise RuntimeError("overpass failed")


def fetch_weather(c, lat, lon):
    path = os.path.join(CACHE, f"wx_{c}.json")
    if os.path.exists(path):
        return json.load(open(path))
    url = (f"https://archive-api.open-meteo.com/v1/archive?latitude={lat}&longitude={lon}"
           f"&start_date=2025-01-01&end_date=2025-12-31&timezone=GMT"
           f"&hourly=shortwave_radiation,direct_normal_irradiance,diffuse_radiation")
    d = requests.get(url, timeout=120).json(); json.dump(d, open(path, "w")); return d


def parse_h(tags, default_h):
    def num(v):
        m = re.match(r"\s*([0-9]+(?:\.[0-9]+)?)", str(v)); return float(m.group(1)) if m else None
    h = num(tags.get("height", "")) if "height" in tags else None
    if h is None and "building:levels" in tags:
        lv = num(tags["building:levels"]); h = lv * 3.3 + 1.5 if lv else None
    if h is None:
        h = default_h
    return float(min(max(h, 3.0), 550.0))


def osm_polys(d):
    out = []
    for el in d["elements"]:
        tags = el.get("tags", {})
        if tags.get("building") in (None, "no") :
            continue
        if el["type"] == "way" and "geometry" in el:
            rings = [[(p["lon"], p["lat"]) for p in el["geometry"]]]
        elif el["type"] == "relation":
            rings = [[(p["lon"], p["lat"]) for p in m["geometry"]] for m in el.get("members", [])
                     if m.get("role") == "outer" and "geometry" in m]
        else:
            continue
        for r in rings:
            if len(r) >= 4:
                out.append((f"{el['type'][0]}{el['id']}", r, tags))
    return out


# ---------------------------------------------------------------- solar geometry (NOAA)
def sun_pos(times_utc_hours_since_2025, lat, lon):
    """times: np array of UTC hours since 2025-01-01 00:00 (use mid-hour). returns elevation, azimuth (deg, az from N cw)."""
    t = np.asarray(times_utc_hours_since_2025, dtype=np.float64)
    doy = t // 24  # 0-based
    hr = t % 24
    g = 2 * math.pi / 365 * (doy + (hr - 12) / 24)
    eqt = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g) - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    dec = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g) + 0.000907 * np.sin(2 * g)
           - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    tst = hr * 60 + eqt + 4 * lon
    ha = np.radians(tst / 4 - 180)
    la = math.radians(lat)
    cosz = np.sin(la) * np.sin(dec) + np.cos(la) * np.cos(dec) * np.cos(ha)
    z = np.arccos(np.clip(cosz, -1, 1))
    el = 90 - np.degrees(z)
    az = np.degrees(np.arctan2(np.sin(ha), np.cos(ha) * np.sin(la) - np.tan(dec) * np.cos(la))) + 180
    return el, az % 360


# ---------------------------------------------------------------- main
def run(cid):
    t0 = time.time()
    c = CITIES[cid]; lat0, lon0, half = c["lat"], c["lon"], c["half"]
    mx = 111320 * math.cos(math.radians(lat0)); my = 110540.0
    pad = 300  # metres of context around the analysed area (tall neighbours cast shadows)
    W = H = int(2 * (half + pad) / RES)
    bbox_ctx = [lon0 - (half + pad) / mx, lat0 - (half + pad) / my, lon0 + (half + pad) / mx, lat0 + (half + pad) / my]
    bbox = [lon0 - half / mx, lat0 - half / my, lon0 + half / mx, lat0 + half / my]

    log(cid, "fetch OSM + weather")
    osm = fetch_osm(cid, bbox_ctx); wx = fetch_weather(cid, lat0, lon0)
    polys = osm_polys(osm)
    log(f"{len(polys)} building polygons")

    def to_px(lon, lat):
        return ((lon - lon0) * mx + half + pad) / RES, ((lat0 - lat) * my + half + pad) / RES

    # ---- rasterize DSM + building id
    recs = []
    for bid, ring, tags in polys:
        h = parse_h(tags, c["default_h"])
        recs.append((h, bid, ring, tags))
    recs.sort(key=lambda r: r[0])  # tall last so they win
    dsm = Image.new("F", (W, H), 0.0); ids = Image.new("I", (W, H), 0)
    dd, di = ImageDraw.Draw(dsm), ImageDraw.Draw(ids)
    for k, (h, bid, ring, tags) in enumerate(recs, start=1):
        pts = [to_px(lo, la) for lo, la in ring]
        dd.polygon(pts, fill=float(h)); di.polygon(pts, fill=k)
    dsm = np.array(dsm, dtype=np.float32); ids = np.array(ids, dtype=np.int64)
    log("DSM", dsm.shape, "max h", dsm.max())

    # inner analysis mask
    inner = np.zeros_like(ids, dtype=bool); p0, p1 = int(pad / RES), int((pad + 2 * half) / RES)
    inner[p0:p1, p0:p1] = True
    roof = (ids > 0) & inner
    ry, rx = np.nonzero(roof)
    log("roof pixels", len(ry))

    # ---- horizon ray-march (whole-grid shifted DSM, max elevation angle per azimuth)
    D = torch.from_numpy(dsm).to(DEV)
    dists = np.concatenate([np.arange(RES, 40, RES), np.arange(40, 150, 2.5 * RES), np.arange(150, 600, 7.5 * RES)])
    ryt = torch.from_numpy(ry).to(DEV); rxt = torch.from_numpy(rx).to(DEV)
    hor = torch.empty((N_AZ, len(ry)), device=DEV, dtype=torch.float32)
    tg = time.time()
    Dp = D + 0.25
    for a in range(N_AZ):
        az = 2 * math.pi * a / N_AZ
        dx, dy = math.sin(az), -math.cos(az)  # north = -y in image
        best = torch.zeros_like(D)
        for dist in dists:
            ox = int(round(dx * dist / RES)); oy = int(round(dy * dist / RES))
            if abs(ox) >= W or abs(oy) >= H:
                continue
            # shifted[y,x] = D[y+oy, x+ox]
            ys0, ys1 = max(0, -oy), H - max(0, oy); xs0, xs1 = max(0, -ox), W - max(0, ox)
            sh = D[ys0 + oy:ys1 + oy, xs0 + ox:xs1 + ox]
            v = (sh - Dp[ys0:ys1, xs0:xs1]) * (1.0 / dist)
            torch.maximum(best[ys0:ys1, xs0:xs1], v, out=best[ys0:ys1, xs0:xs1])
        hor[a] = torch.atan(best[ryt, rxt])
        if a % 16 == 0:
            log(f"  az {a}/{N_AZ}")
    log(f"horizon: {N_AZ} az x {len(dists)} steps x {W*H} px in {time.time()-tg:.1f}s "
        f"({N_AZ*len(dists)*W*H/1e9:.1f} G ray samples)")

    # sky view factor (isotropic): mean cos^2(horizon)
    svf = (torch.cos(hor) ** 2).mean(0)

    # ---- hourly irradiance accumulation
    hh = wx["hourly"]
    dni = np.nan_to_num(np.array(hh["direct_normal_irradiance"], dtype=np.float64))
    dhi = np.nan_to_num(np.array(hh["diffuse_radiation"], dtype=np.float64))
    ghi = np.nan_to_num(np.array(hh["shortwave_radiation"], dtype=np.float64))
    n = len(dni); tmid = np.arange(n) - 0.5  # Open-Meteo values are preceding-hour means
    el, az = sun_pos(tmid, lat0, lon0)
    month = np.array([int(s[5:7]) - 1 for s in hh["time"]])
    E = np.zeros((12, len(ry)), dtype=np.float64)
    Eun = np.zeros(12)
    svf_np = svf.cpu().numpy()
    tg = time.time()
    hor_t = hor
    acc = torch.zeros((12, len(ry)), device=DEV, dtype=torch.float32)
    for i in range(n):
        if el[i] <= 0.5 and dhi[i] <= 0:
            continue
        m = month[i]
        direct = 0.0
        if el[i] > 0.5 and dni[i] > 0:
            f = az[i] / 360 * N_AZ; i0 = int(f) % N_AZ; i1 = (i0 + 1) % N_AZ; w = f - int(f)
            hz = hor_t[i0] * (1 - w) + hor_t[i1] * w
            vis = (math.radians(el[i]) > hz).float()
            direct = vis * float(dni[i] * math.sin(math.radians(el[i])))
            Eun[m] += dni[i] * math.sin(math.radians(el[i]))
        Eun[m] += dhi[i]
        acc[m] += direct + svf * float(dhi[i]) if torch.is_tensor(direct) else svf * float(dhi[i])
    E = acc.double().cpu().numpy() / 1000.0  # kWh/m2 per month
    Eun = Eun / 1000.0
    Ey = E.sum(0); Eun_y = Eun.sum()
    log(f"hourly accumulation {n} h in {time.time()-tg:.1f}s; unshaded {Eun_y:.0f} kWh/m2/yr, GHI {ghi.sum()/1000:.0f}, "
        f"roof mean {Ey.mean():.0f}")

    # ---- per-building aggregation
    k_of_px = ids[ry, rx]
    nb = len(recs) + 1
    cnt = np.bincount(k_of_px, minlength=nb).astype(np.float64)
    good = Ey >= A["min_rel_yield"] * Eun_y
    sumE = np.bincount(k_of_px, weights=Ey, minlength=nb)
    sumEgood = np.bincount(k_of_px, weights=Ey * good, minlength=nb)
    cntgood = np.bincount(k_of_px, weights=good.astype(float), minlength=nb)
    monthly_good = np.stack([np.bincount(k_of_px, weights=E[m] * good, minlength=nb) for m in range(12)])
    feats = []
    kwh_per_m2_irr = A["panel_eff"] * A["perf_ratio"] * A["usable_frac"] * RES * RES
    tot = dict(n_buildings=0, roof_area_m2=0.0, usable_area_m2=0.0, pv_kwp=0.0, annual_mwh=0.0, capex_usd=0.0, unshaded_mwh=0.0)
    monthly_tot = np.zeros(12)
    for k, (h, bid, ring, tags) in enumerate(recs, start=1):
        a = cnt[k] * RES * RES
        if a < 40:
            continue
        cen_lon = np.mean([p[0] for p in ring]); cen_lat = np.mean([p[1] for p in ring])
        if not (bbox[0] <= cen_lon <= bbox[2] and bbox[1] <= cen_lat <= bbox[3]):
            continue
        y_m2 = sumE[k] / cnt[k]
        usable = cntgood[k] * RES * RES * A["usable_frac"]
        kwh = sumEgood[k] * kwh_per_m2_irr
        kwp = usable * A["panel_eff"]
        capex = kwp * A["capex_per_kwp"]
        sav = kwh * A["elec_price"]
        payback = capex / sav if sav > 1 else 99.0
        shade = 1 - y_m2 / Eun_y
        co2 = kwh * A["grid_co2_kg_kwh"] / 1000
        name = tags.get("name") or tags.get("addr:housenumber", "") + (" " + tags.get("addr:street", "") if tags.get("addr:street") else "")
        feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[round(x, 7), round(y, 7)] for x, y in ring]]},
                      "properties": dict(id=bid, name=name.strip(), h=round(h, 1), area_m2=round(a), usable_m2=round(usable),
                                         yield_kwh_m2=round(y_m2, 1), shade_loss=round(max(shade, 0), 3), pv_kwp=round(kwp, 1),
                                         pv_kwh=round(kwh), capex_usd=round(capex), payback_yr=round(min(payback, 99), 1),
                                         co2_t=round(co2, 2), monthly_kwh=[round(v * kwh_per_m2_irr) for v in monthly_good[:, k]])})
        tot["n_buildings"] += 1; tot["roof_area_m2"] += a; tot["usable_area_m2"] += usable; tot["pv_kwp"] += kwp
        tot["annual_mwh"] += kwh / 1000; tot["capex_usd"] += capex
        tot["unshaded_mwh"] += a * A["usable_frac"] * Eun_y * A["panel_eff"] * A["perf_ratio"] / 1000
        monthly_tot += monthly_good[:, k] * kwh_per_m2_irr / 1000
    feats.sort(key=lambda f: f["properties"]["payback_yr"])
    for r, f in enumerate(feats, 1):
        f["properties"]["rank"] = r
    tot["homes_powered"] = round(tot["annual_mwh"] * 1000 / A["home_kwh"])
    tot["co2_t"] = round(tot["annual_mwh"] * A["grid_co2_kg_kwh"])
    tot["avg_shade_loss"] = round(1 - (sum(f["properties"]["yield_kwh_m2"] * f["properties"]["area_m2"] for f in feats)
                                   / max(tot["roof_area_m2"], 1)) / Eun_y, 3)
    tot = {k: (round(v, 1) if isinstance(v, float) and k != "avg_shade_loss" else v) for k, v in tot.items()}
    tot["avg_shade_loss"] = round(sum(f["properties"]["area_m2"] * f["properties"]["shade_loss"] for f in feats) / max(sum(f["properties"]["area_m2"] for f in feats), 1), 3)
    tot["naive_overestimate"] = round(tot["unshaded_mwh"] / max(tot["annual_mwh"], 1e-6), 2)

    # ---- heat raster (inner area only), plasma-like ramp
    stops = np.array([[13, 8, 135], [126, 3, 168], [204, 71, 120], [248, 149, 64], [240, 249, 33]], dtype=np.float64)
    v = np.clip((Ey / Eun_y - 0.2) / 0.8, 0, 1) * (len(stops) - 1)
    i0 = np.floor(v).astype(int).clip(0, len(stops) - 2); fr = (v - i0)[:, None]
    col = stops[i0] * (1 - fr) + stops[i0 + 1] * fr
    img = np.zeros((H, W, 4), dtype=np.uint8)
    img[ry, rx, :3] = col.astype(np.uint8); img[ry, rx, 3] = 235
    img = img[p0:p1, p0:p1]
    Image.fromarray(img).save(os.path.join(OUT, f"{cid}_irr.png"), optimize=True)

    meta = dict(id=cid, name=c["name"], country=c["country"], center=[lon0, lat0], zoom=15.3, pitch=55, bearing=c["bearing"],
                bbox=bbox, lat=lat0, lon=lon0, tz_offset_h=c["tz"], totals=tot,
                monthly_mwh=[round(x, 1) for x in monthly_tot], ghi_kwh_m2_year=round(ghi.sum() / 1000, 1),
                unshaded_kwh_m2_year=round(Eun_y, 1), irr_png=f"{cid}_irr.png", irr_bounds=bbox, assumptions=A,
                engine=dict(res_m=RES, n_azimuth=N_AZ, n_ray_steps=len(dists), max_ray_m=600, roof_pixels=int(len(ry)),
                            ray_samples=int(N_AZ * len(dists) * W * H), hours=int(n), runtime_s=round(time.time() - t0, 1),
                            device=DEV, weather="Open-Meteo ERA5 archive 2025 hourly",
                            buildings="OpenStreetMap"))
    # gaussian-splat point export: roofs (all) + ground (subsampled); float32 [x_east_m, y_north_m, z_m, rel_irr]
    rel = np.clip(Ey / Eun_y, 0, 1.2)
    xs = rx * RES - (half + pad); ys = (half + pad) - ry * RES
    pts = [np.stack([xs, ys, dsm[ry, rx], rel], 1)]
    gy, gx = np.nonzero((ids == 0) & inner); sel = np.random.default_rng(0).random(len(gy)) < 0.35
    gy, gx = gy[sel], gx[sel]
    pts.append(np.stack([gx * RES - (half + pad), (half + pad) - gy * RES, np.zeros(len(gy)), -np.ones(len(gy))], 1))
    P = np.concatenate(pts)
    cap = int(os.environ.get("ST_SPLAT_MAX", "700000"))
    if len(P) > cap:
        P = P[np.sort(np.random.default_rng(1).choice(len(P), cap, replace=False))]
    Q = np.empty((len(P), 4), dtype="<i2")
    Q[:, 0:3] = np.clip(np.round(P[:, 0:3] * 10), -32767, 32767); Q[:, 3] = np.clip(np.round(P[:, 3] * 10000), -10000, 12000)
    Q.tofile(os.path.join(OUT, f"{cid}_splats.bin"))
    meta["splat_bin"] = f"{cid}_splats.bin"; meta["splat_count"] = int(len(P)); meta["splat_format"] = "int16x4-v2"; meta["splat_scale"] = 0.1
    meta["splat_res_m"] = RES
    json.dump(meta, open(os.path.join(OUT, f"{cid}_meta.json"), "w"), indent=1)
    json.dump({"type": "FeatureCollection", "features": feats}, open(os.path.join(OUT, f"{cid}_buildings.geojson"), "w"),
              separators=(",", ":"))
    log(cid, "done", json.dumps(tot), f"{time.time()-t0:.1f}s")


if __name__ == "__main__":
    for cid in sys.argv[1:]:
        run(cid)
    idx = [dict(id=k, name=v["name"], country=v["country"]) for k, v in CITIES.items()
           if os.path.exists(os.path.join(OUT, f"{k}_meta.json"))]
    json.dump(idx, open(os.path.join(OUT, "cities.json"), "w"), indent=1)
