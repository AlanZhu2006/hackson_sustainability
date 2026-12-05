"""Real 3D Gaussian Splatting twin (CityGaussian SciArt checkpoint) -> pruned .splat (photo) + .splat (solar exposure).

Solar: up-axis from camera poses, normals = shortest Gaussian axis, occupancy voxel grid from opaque Gaussians,
GPU ray-march toward binned 2025 hourly sun positions (Open-Meteo DNI/DHI) -> annual irradiance per Gaussian.
usage: python gs_solar.py point_cloud.ply cameras.json out_dir [n_keep]
"""
import json, math, os, sys, time
import numpy as np, torch, requests

ply, camf, out = sys.argv[1], sys.argv[2], sys.argv[3]
N_KEEP = int(sys.argv[4]) if len(sys.argv) > 4 else 1_400_000
LAT, LON = 22.535, 113.935   # UrbanScene3D Sci-Art (Shenzhen)
dev = "cuda" if torch.cuda.is_available() else "cpu"
os.makedirs(out, exist_ok=True)
t0 = time.time()
def log(*a): print(f"[{time.time()-t0:6.1f}s]", *a, flush=True)

# ---------- read binary ply
with open(ply, "rb") as f:
    props = []
    while True:
        l = f.readline().decode().strip()
        if l.startswith("element vertex"): n = int(l.split()[-1])
        if l.startswith("property"): props.append(l.split()[-1])
        if l == "end_header": break
    data = np.fromfile(f, dtype=np.float32, count=n * len(props)).reshape(n, len(props))
P = {k: data[:, i] for i, k in enumerate(props)}
xyz = np.stack([P["x"], P["y"], P["z"]], 1)
op = 1 / (1 + np.exp(-P["opacity"]))
sc = np.exp(np.stack([P["scale_0"], P["scale_1"], P["scale_2"]], 1))
q = np.stack([P["rot_0"], P["rot_1"], P["rot_2"], P["rot_3"]], 1); q /= np.linalg.norm(q, axis=1, keepdims=True)
C0 = 0.28209479177387814
rgb = np.clip(0.5 + C0 * np.stack([P["f_dc_0"], P["f_dc_1"], P["f_dc_2"]], 1), 0, 1)
log("gaussians", n)

# ---------- up axis + scene frame from cameras (3DGS cameras.json: position, rotation (c2w R))
cams = json.load(open(camf))
cpos = np.array([c["position"] for c in cams]); R = np.array([c["rotation"] for c in cams])
look = R[:, :, 2]                       # camera +z (viewing direction) in world
up = -look.mean(0); up /= np.linalg.norm(up)   # aerial: cameras look down -> up = -mean view dir
# robust centre / extent from cameras footprint
cen = np.median(xyz[op > 0.5], 0)
e1 = np.cross(up, [1, 0, 0]); e1 = e1 if np.linalg.norm(e1) > 1e-3 else np.cross(up, [0, 1, 0]); e1 /= np.linalg.norm(e1)
e2 = np.cross(up, e1)
B = np.stack([e1, up, e2])              # new frame: x=e1, y=up, z=e2  (three.js y-up)
log("up", up.round(3), "cam height spread", np.ptp(cpos @ up))

# ---------- prune
d = (xyz - cen) @ B.T
r_h = np.linalg.norm(d[:, [0, 2]], axis=1)
R_keep = np.percentile(r_h[op > 0.5], 97)
vol = sc.prod(1) ** (1 / 3)
h_up = d[:, 1]; cam_h = (cpos - cen) @ up; cam_r = np.linalg.norm((cpos - cen) - np.outer((cpos - cen) @ up, up), axis=1)
ground = np.percentile(h_up[op > 0.3], 40)
R_keep = float(np.percentile(cam_r, 95)) * 1.15            # only where the aerial cameras actually looked
H_top = float(np.median(cam_h)) - 0.15 * (float(np.median(cam_h)) - ground)   # below the camera layer -> no sky floaters
ok = (op > 0.08) & (r_h < R_keep) & (h_up < H_top) & (h_up > ground - 30) & (sc.max(1) < np.percentile(sc.max(1), 99))
log("ground", round(float(ground), 1), "H_top", round(H_top, 1), "R_keep", round(R_keep, 1))
imp = op * np.cbrt(sc.prod(1)) ** 2
idx = np.nonzero(ok)[0]
if len(idx) > N_KEEP: idx = idx[np.argsort(-imp[idx])[:N_KEEP]]
log("keep", len(idx), "of", n)
xyz, op, sc, q, rgb, d = xyz[idx], op[idx], sc[idx], q[idx], rgb[idx], d[idx]

# rotate quaternions into new frame: q' = qB * q   (wxyz)
def mat2quat(M):
    w = math.sqrt(max(0, 1 + M[0, 0] + M[1, 1] + M[2, 2])) / 2
    x = math.copysign(math.sqrt(max(0, 1 + M[0, 0] - M[1, 1] - M[2, 2])) / 2, M[2, 1] - M[1, 2])
    y = math.copysign(math.sqrt(max(0, 1 - M[0, 0] + M[1, 1] - M[2, 2])) / 2, M[0, 2] - M[2, 0])
    z = math.copysign(math.sqrt(max(0, 1 - M[0, 0] - M[1, 1] + M[2, 2])) / 2, M[1, 0] - M[0, 1])
    return np.array([w, x, y, z])
Bq = B if np.linalg.det(B) > 0 else B * np.array([[1], [1], [-1]])
if np.linalg.det(B) < 0: d[:, 2] *= -1
qb = mat2quat(Bq)
def qmul(a, b):
    w1, x1, y1, z1 = a; w2, x2, y2, z2 = b.T
    return np.stack([w1*w2 - x1*x2 - y1*y2 - z1*z2, w1*x2 + x1*w2 + y1*z2 - z1*y2, w1*y2 - x1*z2 + y1*w2 + z1*x2, w1*z2 + x1*y2 - y1*x2 + z1*w2], 1)
q2 = qmul(qb, q)
scale_norm = R_keep / 400.0   # normalise scene so footprint radius ~400 units ("metres-ish")
pos = d / scale_norm; scs = sc / scale_norm

# ---------- normals: shortest axis of each Gaussian (rotation of local axis k)
def quat2mat(qq):
    w, x, y, z = qq.T
    return np.stack([np.stack([1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)], -1),
                     np.stack([2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)], -1),
                     np.stack([2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)], -1)], 1)
Rm = quat2mat(q2)
k = np.argmin(scs, 1)
nrm = Rm[np.arange(len(k)), :, k]
nrm *= np.sign(nrm[:, 1:2] + 1e-6)     # face upward hemisphere
flat_ratio = scs.min(1) / (np.sort(scs, 1)[:, 1] + 1e-9)
nrm[flat_ratio > 0.6] = [0, 1, 0]       # blobby gaussians: treat as horizontal

# ---------- weather + sun bins
wx = requests.get(f"https://archive-api.open-meteo.com/v1/archive?latitude={LAT}&longitude={LON}&start_date=2025-01-01&end_date=2025-12-31"
                  f"&timezone=GMT&hourly=direct_normal_irradiance,diffuse_radiation", timeout=120).json()["hourly"]
dni = np.nan_to_num(np.array(wx["direct_normal_irradiance"], float)); dhi = np.nan_to_num(np.array(wx["diffuse_radiation"], float))
t = np.arange(len(dni)) - 0.5; doy = t // 24; hr = t % 24
g = 2*np.pi/365*(doy + (hr-12)/24)
eqt = 229.18*(0.000075+0.001868*np.cos(g)-0.032077*np.sin(g)-0.014615*np.cos(2*g)-0.040849*np.sin(2*g))
dec = 0.006918-0.399912*np.cos(g)+0.070257*np.sin(g)-0.006758*np.cos(2*g)+0.000907*np.sin(2*g)-0.002697*np.cos(3*g)+0.00148*np.sin(3*g)
ha = np.radians((hr*60+eqt+4*LON)/4-180); la = math.radians(LAT)
el = np.arcsin(np.clip(np.sin(la)*np.sin(dec)+np.cos(la)*np.cos(dec)*np.cos(ha), -1, 1))
az = (np.arctan2(np.sin(ha), np.cos(ha)*np.sin(la)-np.tan(dec)*np.cos(la)) + np.pi) % (2*np.pi)
m = (el > math.radians(2)) & (dni > 0)
# bin by 5deg az x 3deg el, energy-weighted direction
bi = (np.degrees(az[m])//5).astype(int)*100 + (np.degrees(el[m])//3).astype(int)
ub, inv = np.unique(bi, return_inverse=True)
W = np.bincount(inv, weights=dni[m]) / 1000.0  # kWh/m2 normal
sx = np.bincount(inv, weights=dni[m]*np.cos(el[m])*np.sin(az[m])); sy = np.bincount(inv, weights=dni[m]*np.sin(el[m])); sz = np.bincount(inv, weights=dni[m]*np.cos(el[m])*-np.cos(az[m]))
S = np.stack([sx, sy, sz], 1); S /= np.linalg.norm(S, axis=1, keepdims=True)   # x=east(assumed), y=up, z=-north(assumed)
DHI = dhi.sum()/1000
log("sun bins", len(W), "DNI", W.sum().round(), "DHI", round(DHI))

# ---------- occupancy grid + GPU ray march
vox = 1.5
lo = pos.min(0) - 5; dims = np.ceil((pos.max(0) + 5 - lo) / vox).astype(int)
occ = torch.zeros(tuple(dims), dtype=torch.bool, device=dev)
solid = op > 0.35
vi = torch.from_numpy(((pos[solid] - lo) / vox).astype(np.int64)).to(dev)
occ[vi[:, 0], vi[:, 1], vi[:, 2]] = True
log("grid", dims, "occupied", int(occ.sum()))
Pt = torch.from_numpy(pos).float().to(dev); Nt = torch.from_numpy(nrm).float().to(dev)
St = torch.from_numpy(S).float().to(dev); Wt = torch.from_numpy(W).float().to(dev)
E = torch.zeros(len(pos), device=dev); steps = torch.arange(2, 160, device=dev).float() * vox * 0.9
dimt = torch.tensor(dims, device=dev)
for c0 in range(0, len(pos), 200_000):
    p = Pt[c0:c0+200_000] + Nt[c0:c0+200_000] * vox * 1.2; nn = Nt[c0:c0+200_000]
    acc = torch.zeros(len(p), device=dev)
    for b in range(len(W)):
        s = St[b]; cos = (nn @ s).clamp(min=0)
        live = cos > 0
        if not live.any(): continue
        pts = p[live, None, :] + steps[None, :, None] * s[None, None, :]
        ii = ((pts - torch.from_numpy(lo).float().to(dev)) / vox).long()
        inside = ((ii >= 0) & (ii < dimt)).all(-1)
        ii = torch.minimum(ii.clamp(min=0), dimt - 1)
        hit = (occ[ii[..., 0], ii[..., 1], ii[..., 2]] & inside).any(1)
        acc[live] += (~hit).float() * cos[live] * Wt[b]
    E[c0:c0+200_000] = acc + DHI * (1 + nn[:, 1]) / 2 * 0.85
Enp = E.cpu().numpy()
Eref = W @ np.clip(S[:, 1], 0, None) + DHI   # unshaded horizontal
rel = Enp / Eref
log("irradiance rel: mean", rel.mean().round(3), "p10/p50/p90", np.percentile(rel, [10, 50, 90]).round(3))

# ---------- write .splat (antimatter15 format: pos f32x3, scale f32x3, rgba u8x4, rot u8x4 (wxyz*128+128))
def write_splat(path, col):
    order = np.argsort(-(scs.prod(1) * op))
    buf = np.zeros(len(pos), dtype=[("p", "<f4", 3), ("s", "<f4", 3), ("c", "u1", 4), ("r", "u1", 4)])
    buf["p"] = pos[order]; buf["s"] = scs[order]
    buf["c"][:, :3] = (col[order] * 255).clip(0, 255); buf["c"][:, 3] = (op[order] * 255).clip(0, 255)
    buf["r"] = (q2[order] * 128 + 128).clip(0, 255)
    buf.tofile(path); log("wrote", path, os.path.getsize(path) / 1e6, "MB")
write_splat(os.path.join(out, "sciart_photo.splat"), rgb)
stops = np.array([[13, 8, 135], [126, 3, 168], [204, 71, 120], [248, 149, 64], [240, 249, 33]]) / 255
v = np.clip((rel - 0.15) / 0.85, 0, 1) * 4; i0 = np.floor(v).astype(int).clip(0, 3); fr = (v - i0)[:, None]
sol = stops[i0] * (1 - fr) + stops[i0 + 1] * fr
sol = sol * 0.85 + rgb.mean(1, keepdims=True) * 0.15   # keep a hint of texture
write_splat(os.path.join(out, "sciart_solar.splat"), sol)
roofish = (nrm[:, 1] > 0.85)
summary = dict(scene="UrbanScene3D Sci-Art (CityGaussian V1 checkpoint, TeslaYang123/CityGaussian)", n_gaussians_raw=int(n), n_gaussians=int(len(pos)),
               lat=LAT, lon=LON, sun_bins=int(len(W)), dni_kwh_m2=round(float(W.sum())), dhi_kwh_m2=round(float(DHI)),
               unshaded_horizontal_kwh_m2=round(float(Eref)), mean_rel_upfacing=round(float(rel[roofish].mean()), 3),
               frac_upfacing_shaded_gt30=round(float((rel[roofish] < 0.7).mean()), 3), voxel=vox, scale_norm=float(scale_norm),
               note="north direction of the reconstruction is assumed (scene axes not georeferenced)", runtime_s=round(time.time() - t0, 1), device=dev)
json.dump(summary, open(os.path.join(out, "sciart_meta.json"), "w"), indent=1); log(summary)

# ---------- relighting payload: per-Gaussian sun visibility bits for 3 days x 16 hours + normal (same order as .splat)
order = np.argsort(-(scs.prod(1) * op))
DAYS = [("Jun 21", 171), ("Mar 20", 78), ("Dec 21", 354)]; TZ = 8
HOURS = np.arange(5, 21)          # local clock hours 05:00 .. 20:00 (16 samples)
mon_of = {171: 6, 78: 3, 354: 12}
months = np.array([int(s[5:7]) for s in wx["time"]])
vis_bits = np.zeros((len(pos), 3), dtype=np.uint16)
sun_tab = []
for di, (_, doy0) in enumerate(DAYS):
    rows = []
    for hi, hloc in enumerate(HOURS):
        hutc = hloc - TZ
        gg = 2*np.pi/365*(doy0 + (hutc-12)/24)
        eq = 229.18*(0.000075+0.001868*np.cos(gg)-0.032077*np.sin(gg)-0.014615*np.cos(2*gg)-0.040849*np.sin(2*gg))
        de = 0.006918-0.399912*np.cos(gg)+0.070257*np.sin(gg)-0.006758*np.cos(2*gg)+0.000907*np.sin(2*gg)-0.002697*np.cos(3*gg)+0.00148*np.sin(3*gg)
        h_ = np.radians(((hutc % 24)*60+eq+4*LON)/4-180)
        e_ = math.asin(max(-1, min(1, math.sin(la)*math.sin(de)+math.cos(la)*math.cos(de)*math.cos(h_))))
        a_ = (math.atan2(math.sin(h_), math.cos(h_)*math.sin(la)-math.tan(de)*math.cos(la)) + math.pi) % (2*math.pi)
        s = np.array([math.cos(e_)*math.sin(a_), math.sin(e_), -math.cos(e_)*math.cos(a_)])
        # month-hour mean of real 2025 weather (UTC hour index)
        sel = (months == mon_of[doy0]) & ((np.arange(len(dni)) % 24) == (hutc % 24))
        rows.append(dict(hour=int(hloc), el=round(math.degrees(e_), 2), az=round(math.degrees(a_), 2), s=[round(float(v), 5) for v in s],
                         dni=round(float(dni[sel].mean()), 1), dhi=round(float(dhi[sel].mean()), 1)))
        if e_ <= math.radians(1): continue
        st = torch.tensor(s, dtype=torch.float32, device=dev)
        for c0 in range(0, len(pos), 200_000):
            p = Pt[c0:c0+200_000] + Nt[c0:c0+200_000] * vox * 1.2
            pts = p[:, None, :] + steps[None, :, None] * st[None, None, :]
            ii = ((pts - torch.from_numpy(lo).float().to(dev)) / vox).long()
            inside = ((ii >= 0) & (ii < dimt)).all(-1)
            ii = torch.minimum(ii.clamp(min=0), dimt - 1)
            hit = (occ[ii[..., 0], ii[..., 1], ii[..., 2]] & inside).any(1)
            vis_bits[c0:c0+200_000, di] |= ((~hit).cpu().numpy().astype(np.uint16) << hi)
    sun_tab.append(dict(label=DAYS[di][0], doy=doy0, hours=rows))
rec = np.zeros(len(pos), dtype=[("v", "<u2", 3), ("n", "i1", 3), ("pad", "u1")])
rec["v"] = vis_bits[order]; rec["n"] = np.clip(np.round(nrm[order] * 127), -127, 127)
rec.tofile(os.path.join(out, "sciart_relight.bin"))
json.dump(dict(format="per Gaussian (same order as .splat): uint16 x3 sun-visibility bitmasks (bit h = HOURS[h]) for days[0..2], int8 x3 normal*127, uint8 pad; 10 bytes",
               frame="x=east(assumed), y=up, z=-north(assumed); sun vector s=[cos(el)sin(az), sin(el), -cos(el)cos(az)]",
               lat=LAT, lon=LON, tz=TZ, hours=[int(h) for h in HOURS], days=sun_tab, weather="Open-Meteo 2025 hourly DNI/DHI, month-hour mean"),
          open(os.path.join(out, "sciart_relight.json"), "w"), indent=1)
log("relight payload written", os.path.getsize(os.path.join(out, "sciart_relight.bin")) / 1e6, "MB; lit fraction Jun noon",
    float(((vis_bits[:, 0] >> 7) & 1).mean()))
