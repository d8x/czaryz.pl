"""v2: terrain texture variants (de-shadowed), tree kinds, roof overhangs.
Regenerates everything in public/assets/ from data/raw (+ data/work/{bbox,alignment,buildings_compare*}). Run: uv run python tools/build_assets.py
Frame: x = E-E0, y = H-H0, z = -(N-N0). Internally all geometry is kept in absolute (E, N, H) and converted when written."""
import os, json, sys, io, re, zipfile, math, time, datetime, pickle, collections
from pathlib import Path
import numpy as np, rasterio
from rasterio import features
from scipy import ndimage as ndi
from scipy.spatial import cKDTree
from shapely.geometry import Polygon, MultiPolygon, LineString, MultiLineString, Point, box
from shapely.geometry.polygon import orient
from shapely.ops import unary_union
from shapely.prepared import prep
from shapely import contains_xy
from PIL import Image
import mapbox_earcut as earcut
from lxml import etree
sys.path.insert(0, str(Path(__file__).parent))
import common, glbwrite, trees as treemod, deshadow
from common import ROOT, RAW, WORK, B, GEN, GML

OUT = ROOT / 'public/assets'; OUT.mkdir(parents=True, exist_ok=True)
E0, N0 = 562839, 317541
CELL = 2.0
SHEET = 'M-34-40-D-d-1-3'
bbox = json.load(open(WORK / 'bbox.json'))['bbox_2180']
align = json.load(open(WORK / 'alignment.json'))
OSHIFT_E = align['orto_vs_ndsm']['orto_features_displaced_east_m']     # orto feature E = lidar E + OSHIFT_E
OSHIFT_N = align['orto_vs_ndsm']['orto_features_displaced_north_m']
STATS = {}
t_start = time.time()
def log(*a): print(f'[{time.time()-t_start:6.1f}s]', *a, flush=True)

# ============================================================ rasters / terrain
with rasterio.open(RAW / 'nmt_2023.asc') as r: nmt = r.read(1).astype('f4'); T = r.transform; ND = r.nodata
with rasterio.open(RAW / 'nmpt_2023.asc') as r: nmpt = r.read(1).astype('f4')
nmt_bad = nmt == ND; nmpt_bad = nmpt == ND
if nmt_bad.any():   # fill nodata with nearest valid
    idx = ndi.distance_transform_edt(nmt_bad, return_distances=False, return_indices=True)
    nmt = nmt[tuple(idx)]
nmpt = np.where(nmpt_bad, np.nan, nmpt)
def sample_grid(arr, E, N, order=1):
    E = np.asarray(E, float); c = (E - T.c) / T.a - 0.5; r = (np.asarray(N, float) - T.f) / T.e - 0.5
    return ndi.map_coordinates(arr, [np.atleast_1d(r), np.atleast_1d(c)], order=order, mode='nearest').reshape(E.shape)

cols = int(round((bbox['maxx'] - bbox['minx']) / CELL)) + 1
rows = int(math.ceil((bbox['maxy'] - bbox['miny']) / CELL)) + 1
x0 = bbox['minx'] - E0; z0 = -(bbox['maxy'] - N0)
EXT_E0, EXT_N1 = bbox['minx'], bbox['maxy']                 # NW corner of terrain, absolute
EXT_E1 = EXT_E0 + (cols - 1) * CELL; EXT_N0 = EXT_N1 - (rows - 1) * CELL
EE = EXT_E0 + np.arange(cols) * CELL; NN = EXT_N1 - np.arange(rows) * CELL
GE, GN = np.meshgrid(EE, NN)
abs_h = sample_grid(nmt, GE, GN).astype('f4')
H0 = int(math.floor(abs_h.min()))
hgrid = (abs_h - H0).astype('<f4')
(OUT / 'terrain_h.f32').write_bytes(hgrid.tobytes())
log(f'terrain {cols}x{rows} H0={H0} h range {hgrid.min():.1f}..{hgrid.max():.1f}; nodata cells filled: {int(nmt_bad.sum())}')
def terr(E, N):
    """absolute terrain height (EVRF) from the 2 m grid (what the game will see)"""
    E = np.asarray(E, float); c = (E - EXT_E0) / CELL; r = (EXT_N1 - np.asarray(N, float)) / CELL
    v = ndi.map_coordinates(abs_h, [np.atleast_1d(r), np.atleast_1d(c)], order=1, mode='nearest')
    return v.reshape(E.shape)

# ============================================================ orthophoto (shifted into the lidar frame)
with rasterio.open(RAW / 'orto_2024_rgb.tif') as o:
    ot = o.transform; px = ot.a
    left, top = EXT_E0 + OSHIFT_E, EXT_N1 + OSHIFT_N
    c0 = int(round((left - ot.c) / px)); r0 = int(round((ot.f - top) / -ot.e))
    wpx = int(round((EXT_E1 - EXT_E0) / px)); hpx = int(round((EXT_N1 - EXT_N0) / px))
    ORTO = o.read(window=rasterio.windows.Window(c0, r0, wpx, hpx))[:3]           # lidar-aligned: pixel (r,c) <-> E=EXT_E0+c*px, N=EXT_N1-r*px
log('orto', ORTO.shape)
OTR = rasterio.transform.Affine(px, 0, EXT_E0, 0, -px, EXT_N1)

# ============================================================ roads
WIDTH = {'tertiary': 5.5, 'secondary': 6.5, 'unclassified': 4.5, 'residential': 4.0, 'service': 3.0, 'track': 2.5, 'path': 1.5, 'footway': 1.5}
TERR_BOX = box(EXT_E0, EXT_N0, EXT_E1, EXT_N1)
roads = []
for h in common.osm_lines():
    ty = h['tags']['highway']
    if ty not in WIDTH: continue
    g = h['geom'].intersection(TERR_BOX)
    for ln in ([g] if g.geom_type == 'LineString' else list(getattr(g, 'geoms', []))):
        if ln.geom_type != 'LineString' or ln.length < 1: continue
        n = max(1, int(math.ceil(ln.length / 4.0)))
        pts = np.array([ln.interpolate(d).coords[0] for d in np.linspace(0, ln.length, n + 1)])
        roads.append(dict(type=ty, width=WIDTH[ty], name=None, osm=h['id'], E=pts[:, 0], N=pts[:, 1]))
for rd in roads:
    rd['H'] = terr(rd['E'], rd['N'])
json.dump([dict(type=r['type'], width=r['width'], name=None,
                pts=[[round(float(e - E0), 2), round(float(h - H0), 2), round(float(-(n - N0)), 2)] for e, n, h in zip(r['E'], r['N'], r['H'])])
           for r in roads], open(OUT / 'roads.json', 'w'), separators=(',', ':'))
road_lines = [(LineString(np.c_[r['E'], r['N']]), r) for r in roads]
STATS['roads'] = dict(n=len(roads), by_type=dict(collections.Counter(r['type'] for r in roads)), length_m=round(sum(l.length for l, _ in road_lines)),
                      max_seg_m=round(max(float(np.hypot(np.diff(r['E']), np.diff(r['N'])).max()) for r in roads), 2))
log('roads', STATS['roads'])
facade_roads = prep(unary_union([l for l, r in road_lines if r['type'] not in ('path', 'footway')]))

# ============================================================ mesh helpers
class Mesh:
    def __init__(self, roof=False): self.roof = roof; self.P = []; self.Nn = []; self.UV = []; self.BID = []; self.FAC = []; self.COL = []; self.I = []; self.n = 0; self.tris = 0
    def add(self, P, tri, nrm, uv, bid, fac=0.0, col=None):
        P = np.asarray(P, float); n = len(P)
        self.P.append(P - [E0, N0, H0]); self.Nn.append(np.tile(nrm, (n, 1))); self.UV.append(uv)
        self.BID.append(np.full(n, bid, 'f4')); self.FAC.append(np.full(n, fac, 'f4'))
        if col is not None: self.COL.append(np.tile(col, (n, 1)))
        self.I.append(np.asarray(tri, 'u4') + self.n); self.n += n; self.tris += len(tri)
    def arrays(self):
        P = np.vstack(self.P); N = np.vstack(self.Nn)
        cv = lambda a: np.c_[a[:, 0], a[:, 2], -a[:, 1]].astype('f4')          # (E,N,H) local -> (x, y, z)
        at = {'POSITION': cv(P), 'NORMAL': cv(N), 'TEXCOORD_0': np.vstack(self.UV).astype('f4'), '_BUILDING': np.concatenate(self.BID).astype('f4')}
        if self.roof: at['COLOR_0'] = np.vstack(self.COL).astype('f4')
        else: at['_FACADE'] = np.concatenate(self.FAC).astype('f4')
        return at, np.concatenate(self.I).astype('u4')

def newell(ring):
    r = np.asarray(ring, float); return np.cross(r, np.roll(r, -1, 0)).sum(0) / 2.0

def triangulate(ext, holes, nrm):
    """triangulate a planar 3D polygon in its own plane. Returns verts (m,3), tris (k,3) wound counter-clockwise seen along +nrm."""
    rings = [np.asarray(ext, float)] + [np.asarray(h, float) for h in holes]
    V = np.vstack(rings); o = V[0]
    a = V[1] - o
    for p in V[1:]:
        a = p - o
        if np.linalg.norm(a) > 1e-6: break
    a = a - nrm * a.dot(nrm); a /= np.linalg.norm(a); b = np.cross(nrm, a)
    xy = np.c_[(V - o) @ a, (V - o) @ b]
    ends = np.cumsum([len(r) for r in rings]).astype('u4')
    idx = earcut.triangulate_float64(xy, ends).reshape(-1, 3)
    if len(idx) == 0: return V, idx
    c = np.cross(V[idx[:, 1]] - V[idx[:, 0]], V[idx[:, 2]] - V[idx[:, 0]]) @ nrm
    idx = np.where((c < 0)[:, None], idx[:, [0, 2, 1]], idx)
    ok = np.abs(c) > 1e-9
    return V, idx[ok]

def strip(r):  # drop closing duplicate
    r = [tuple(p) for p in r]
    return r[:-1] if r[0] == r[-1] else r

def sample_orto(poly, shrink=1.0):
    """median roof colour (sRGB 0-255) under poly (lidar frame; ORTO already aligned). Dark (shadow) pixels ignored."""
    for s in (shrink, 0.4, 0.0):
        g = poly.buffer(-s) if s else poly
        if not g.is_empty and g.area >= 1.5: break
    minx, miny, maxx, maxy = g.bounds
    c0 = max(int((minx - EXT_E0) / px) - 1, 0); c1 = min(int((maxx - EXT_E0) / px) + 2, ORTO.shape[2])
    r0 = max(int((EXT_N1 - maxy) / px) - 1, 0); r1 = min(int((EXT_N1 - miny) / px) + 2, ORTO.shape[1])
    if c1 <= c0 or r1 <= r0: return np.array([128, 128, 128])
    m = features.rasterize([(g, 1)], out_shape=(r1 - r0, c1 - c0), transform=OTR * OTR.translation(c0, r0), fill=0, dtype='uint8').astype(bool)
    pix = ORTO[:, r0:r1, c0:c1][:, m].T.astype('f4')
    if len(pix) == 0: return np.array([128, 128, 128])
    lum = pix @ [0.299, 0.587, 0.114]
    mx, mn = pix.max(1), pix.min(1)
    green = (pix[:, 1] > pix[:, 0] + 8) & (pix[:, 1] > pix[:, 2] + 8) & ((mx - mn) / np.maximum(mx, 1) > 0.18)   # saturated green: tree overhang
    keep = (lum > 60) & ~green
    if keep.sum() >= 8: pix = pix[keep]
    return np.median(pix, 0)
def srgb2lin(c):
    c = np.asarray(c, float) / 255.0; return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)

def facade_flag(cx, cy, nx, ny):
    L = math.hypot(nx, ny)
    if L < 1e-6: return 0.0
    nx, ny = nx / L, ny / L
    for ang in (0, 20, -20):
        a = math.radians(ang); dx = nx * math.cos(a) - ny * math.sin(a); dy = nx * math.sin(a) + ny * math.cos(a)
        if facade_roads.intersects(LineString([(cx + dx * 0.15, cy + dy * 0.15), (cx + dx * 30, cy + dy * 30)])): return 1.0
    return 0.0

walls, roofs = Mesh(False), Mesh(True)
binfo = []

def roof_plane_uv(V, nrm):
    """(u,v): u along the slope direction (true metres), v along the horizontal contour direction"""
    gh = np.array([nrm[0], nrm[1]]); L = np.hypot(*gh)
    if L < 1e-3 or abs(nrm[2]) < 1e-6:
        t1 = np.array([1.0, 0, 0]); t2 = np.array([0, 1.0, 0])
    else:
        gh /= L; t1 = np.array([gh[0], gh[1], -(nrm[0] * gh[0] + nrm[1] * gh[1]) / nrm[2]]); t1 /= np.linalg.norm(t1); t2 = np.cross(nrm, t1)
    Pl = V - [E0, N0, H0]
    return np.c_[Pl @ t1, Pl @ t2]

def add_roof_poly(ext, holes, bid, col):
    nrm = newell(ext)
    if np.linalg.norm(nrm) < 1e-6: return
    nrm /= np.linalg.norm(nrm)
    if nrm[2] < 0: nrm = -nrm
    V, tri = triangulate(ext, holes, nrm)
    if len(tri): roofs.add(V, tri, nrm, roof_plane_uv(V, nrm), bid, col=col)

def add_wall_poly(ext, holes, bid, ground_z, fp_prep, fp_poly):
    nrm = newell(ext)
    if np.linalg.norm(nrm) < 1e-6: return
    nrm /= np.linalg.norm(nrm)
    cxy = np.mean(np.asarray(ext)[:, :2], 0)
    h = nrm[:2]; hl = np.hypot(*h)
    if hl > 1e-3 and fp_poly is not None:
        hn = h / hl
        pin = fp_poly.contains(Point(cxy + hn * 0.25)); pout = fp_poly.contains(Point(cxy - hn * 0.25))
        if pin and not pout: nrm = -nrm; h = -h
    V, tri = triangulate(ext, holes, nrm)
    if not len(tri): return
    if hl > 0.5:
        t = np.array([h[1], -h[0]]) / hl; u = (V[:, :2] - cxy) @ t; u = u - u.min()
        fac = facade_flag(cxy[0], cxy[1], h[0], h[1])
    else: u = V[:, 0] - V[:, 0].min(); fac = 0.0
    walls.add(V, tri, nrm, np.c_[u, V[:, 2] - ground_z], bid, fac)

def add_wall_strip(P0, P1, ztop0, ztop1, zb, bid, ubase, ground_z, nout):
    """wall quad between ground zb and a top edge (z at both ends); outward normal nout (xy). Triangles wound outward."""
    L = math.hypot(*(np.array(P1) - P0))
    V = np.array([[P0[0], P0[1], zb], [P1[0], P1[1], zb], [P1[0], P1[1], ztop1], [P0[0], P0[1], ztop0]])
    tri = [[0, 1, 2], [0, 2, 3]]
    uv = np.array([[ubase, zb - ground_z], [ubase + L, zb - ground_z], [ubase + L, ztop1 - ground_z], [ubase, ztop0 - ground_z]])
    cx, cy = (P0[0] + P1[0]) / 2, (P0[1] + P1[1]) / 2
    walls.add(V, tri, np.array([nout[0], nout[1], 0.0]), uv, bid, facade_flag(cx, cy, nout[0], nout[1]))

def ring_sample_pts(poly, step=1.0):
    mnx, mny, mxx, mxy = poly.bounds
    xs, ys = np.meshgrid(np.arange(mnx, mxx + step, step), np.arange(mny, mxy + step, step))
    m = contains_xy(poly, xs, ys)
    bd = np.array(poly.exterior.coords)
    seg = []
    for a, b in zip(bd[:-1], bd[1:]):
        n = max(1, int(np.hypot(*(b - a)) / 0.5)); seg.append(a + (b - a) * np.linspace(0, 1, n + 1)[:, None])
    bd = np.vstack(seg)
    return np.vstack([np.c_[xs[m], ys[m]], bd])

# ============================================================ roof fitting from NMPT (lidar buildings)
def fit_roof(poly, ground):
    """fit flat / gable / hipped to NMPT inside poly. returns dict(model, p..., eave, ridge) in absolute heights."""
    mrr = poly.minimum_rotated_rectangle
    cs = np.array(mrr.exterior.coords)[:4]
    e1, e2 = cs[1] - cs[0], cs[2] - cs[1]
    if np.linalg.norm(e1) >= np.linalg.norm(e2): a = e1 / np.linalg.norm(e1); L, Wd = np.linalg.norm(e1), np.linalg.norm(e2)
    else: a = e2 / np.linalg.norm(e2); L, Wd = np.linalg.norm(e2), np.linalg.norm(e1)
    b = np.array([-a[1], a[0]]); c = np.array(mrr.centroid.coords[0]); hl, hw = L / 2, Wd / 2
    pts = None
    for s in (0.6, 0.3, 0.0):
        g = poly.buffer(-s) if s else poly
        if g.is_empty: continue
        minx, miny, maxx, maxy = g.bounds
        c0 = max(int((minx - T.c) / T.a) - 1, 0); c1 = int((maxx - T.c) / T.a) + 2
        r1 = int((T.f - miny) / -T.e) + 2; r0 = max(int((T.f - maxy) / -T.e) - 1, 0)
        xs = T.c + (np.arange(c0, c1) + 0.5) * T.a; ys = T.f + (np.arange(r0, r1) + 0.5) * T.e
        X, Y = np.meshgrid(xs, ys); m = contains_xy(g, X, Y)
        z = nmpt[r0:r1, c0:c1][m]; ok = ~np.isnan(z)
        if ok.sum() >= 4: pts = np.c_[X[m][ok], Y[m][ok], z[ok]]; break
    if pts is None: return dict(model='flat', c=c, a=a, b=b, hl=hl, hw=hw, top=ground + 3.0, eave=ground + 3.0, ridge=ground + 3.0, n=0, mse=None)
    d = pts[:, :2] - c; p = d @ a; q = d @ b; z = pts[:, 2]
    tg = 1 - np.abs(q) / hw
    th = np.clip(np.minimum(hw - np.abs(q), hl - np.abs(p)) / hw, 0, 1)
    def lsq(t):
        A = np.c_[np.ones_like(t), t]; sol, *_ = np.linalg.lstsq(A, z, rcond=None); return sol, A @ sol - z
    sol, res = lsq(tg)
    keep = np.abs(res) < max(1.2, 2.5 * res.std())
    if keep.sum() >= 4: p, q, z, tg, th = p[keep], q[keep], z[keep], tg[keep], th[keep]
    n = len(z)
    z0 = np.median(z); mse_f = float(np.mean((z - z0) ** 2))
    (ag, bg), rg = lsq(tg); mse_g = float(np.mean(rg ** 2))
    (ah, bh), rh = lsq(th); mse_h = float(np.mean(rh ** 2))
    best = dict(model='flat', top=z0, eave=z0, ridge=z0, mse=mse_f)
    if n >= 8 and bg >= 0.8 and mse_g < 0.7 * mse_f - 1e-3 and 0.1 <= bg / hw <= 1.6:
        best = dict(model='gable', eave=ag, ridge=ag + bg, mse=mse_g)
        if hl > 1.25 * hw and bh >= 0.8 and mse_h < 0.8 * mse_g and 0.1 <= bh / hw <= 1.6:
            best = dict(model='hipped', eave=ah, ridge=ah + bh, mse=mse_h)
    if best['mse'] > 0.3 and n >= 8:      # poorly explained: try a single tilted plane (mono-pitch / sloped roof)
        A = np.c_[np.ones_like(p), p, q]; sol, *_ = np.linalg.lstsq(A, z, rcond=None); mse_s = float(np.mean((A @ sol - z) ** 2))
        if mse_s < 0.6 * best['mse'] and np.hypot(sol[1], sol[2]) <= 0.7:
            corners = np.array([[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]]); zc = sol[0] + corners @ sol[1:]
            best = dict(model='shed', plane=sol, eave=float(zc.min()), ridge=float(zc.max()), mse=mse_s)
    if best['model'] == 'shed':
        lo = best['eave']
        if lo < ground + 2.0: best['plane'] = best['plane'] + [ground + 2.0 - lo, 0, 0]; best['eave'] += ground + 2.0 - lo; best['ridge'] += ground + 2.0 - lo
    elif best['model'] == 'flat': best['top'] = max(best['top'], ground + 2.0); best['eave'] = best['ridge'] = best['top']
    else:
        best['eave'] = max(best['eave'], ground + 2.0); best['ridge'] = max(best['ridge'], best['eave'] + 0.3)
    best.update(c=c, a=a, b=b, hl=hl, hw=hw, n=n, mse_flat=mse_f, mse_gable=mse_g, mse_hip=mse_h)
    return best

def roof_fn(fit):
    c, a, b, hl, hw = fit['c'], fit['a'], fit['b'], fit['hl'], fit['hw']; m = fit['model']
    def f(E, N):
        d = np.c_[np.asarray(E, float) - c[0], np.asarray(N, float) - c[1]]; p = d @ a; q = d @ b
        if m == 'flat': return np.full(len(p), fit['top'])
        if m == 'shed': return fit['plane'][0] + p * fit['plane'][1] + q * fit['plane'][2]
        lo = -0.6 / hw      # the overhang continues the roof plane below the eave line (<= 0.6 m outside)
        if m == 'gable': return fit['eave'] + (fit['ridge'] - fit['eave']) * np.clip(1 - np.abs(q) / hw, lo, 1)
        return fit['eave'] + (fit['ridge'] - fit['eave']) * np.clip(np.minimum(hw - np.abs(q), hl - np.abs(p)) / hw, lo, 1)
    return f

def roof_regions(fit):
    """list of world polygons (planar pieces) + list of break lines (ridge/hips)"""
    c, a, b, hl, hw = fit['c'], fit['a'], fit['b'], fit['hl'], fit['hw']; m = fit['model']
    W = lambda pq: [tuple(c + p * a + q * b) for p, q in pq]
    if m in ('flat', 'shed'): return [None], []
    big = 2.0
    if m == 'gable':
        regs = [Polygon(W([(-hl - big, 0), (hl + big, 0), (hl + big, hw + big), (-hl - big, hw + big)])),
                Polygon(W([(-hl - big, 0), (hl + big, 0), (hl + big, -hw - big), (-hl - big, -hw - big)]))]
        return regs, [LineString(W([(-hl - big, 0), (hl + big, 0)]))]
    s = hl - hw; k = 1.0   # hipped: the four facets continue past the eave along the 45 degree hip lines
    regs = [Polygon(W([(-hl - k, -hw - k), (-hl - k, hw + k), (-s, 0)])),
            Polygon(W([(hl + k, -hw - k), (hl + k, hw + k), (s, 0)])),
            Polygon(W([(-hl - k, -hw - k), (hl + k, -hw - k), (s, 0), (-s, 0)])),
            Polygon(W([(-hl - k, hw + k), (hl + k, hw + k), (s, 0), (-s, 0)]))]
    regs = [r.buffer(0.02, join_style=2) for r in regs]
    lines = [LineString(W([(-s, 0), (s, 0)]))] + [LineString(W(l)) for l in ([(-hl, -hw), (-s, 0)], [(-hl, hw), (-s, 0)], [(hl, -hw), (s, 0)], [(hl, hw), (s, 0)])]
    return regs, lines

EAVE_OVH, GABLE_OVH = 0.4, 0.3
def overhang_outline(poly, fit, others):
    """roof outline of a generated roof: footprint + 0.4 m at the eaves (across the ridge) and 0.3 m at the gable ends (along the ridge).
    hipped: 0.4 m all round; flat / shed: 0.3 m all round. Never reaches into neighbouring buildings."""
    c, a, b, hl, hw = fit['c'], fit['a'], fit['b'], fit['hl'], fit['hw']; m = fit['model']
    ep, eq = {'gable': (GABLE_OVH, EAVE_OVH), 'hipped': (EAVE_OVH, EAVE_OVH)}.get(m, (GABLE_OVH, GABLE_OVH))
    W = lambda pq: [tuple(c + p * a + q * b) for p, q in pq]
    bx = Polygon(W([(-hl - ep, -hw - eq), (hl + ep, -hw - eq), (hl + ep, hw + eq), (-hl - ep, hw + eq)]))
    out = poly.buffer(max(ep, eq), join_style=2).intersection(bx)
    if others is not None and not others.is_empty: out = out.difference(others.buffer(0.1))
    out = out.union(poly)
    if out.geom_type != 'Polygon': out = max(out.geoms, key=lambda g: g.area)
    return out

def build_generated(bid, poly, ground, fit, col, with_roof=True, wall_top=None, rpoly=None):
    """walls (+ fitted roof) for a footprint polygon (absolute coords), ground = min terrain (absolute H)"""
    poly = orient(poly, 1.0)
    f = roof_fn(fit) if with_roof else None
    regs, lines = roof_regions(fit) if with_roof else ([None], [])
    rp = rpoly if rpoly is not None else poly
    if with_roof:
        for reg in regs:
            part = rp if reg is None else rp.intersection(reg)
            for g in ([part] if part.geom_type == 'Polygon' else [q for q in getattr(part, 'geoms', []) if q.geom_type == 'Polygon']):
                if g.area < 0.05: continue
                ext = np.array(g.exterior.coords)[:-1]; z = f(ext[:, 0], ext[:, 1])
                hol = []
                for ih in g.interiors:
                    hh = np.array(ih.coords)[:-1]; hol.append(np.c_[hh, f(hh[:, 0], hh[:, 1])])
                add_roof_poly(np.c_[ext, z], hol, bid, col)
    co = np.array(poly.exterior.coords); ub = 0.0
    for p0, p1 in zip(co[:-1], co[1:]):
        d = p1 - p0; L = np.hypot(*d)
        if L < 0.05: continue
        ts = [0.0, 1.0]
        for ln in lines:
            ix = LineString([p0, p1]).intersection(ln)
            for q in ([ix] if ix.geom_type == 'Point' else list(getattr(ix, 'geoms', []))):
                if q.geom_type == 'Point': ts.append(float(np.hypot(q.x - p0[0], q.y - p0[1]) / L))
        ts = sorted(set(round(t, 4) for t in ts))
        Ps = [p0 + d * t for t in ts]
        zt = f(np.array([q[0] for q in Ps]), np.array([q[1] for q in Ps])) if with_roof else np.full(len(Ps), wall_top)
        zt = np.maximum(zt, ground + 0.5)
        nout = np.array([d[1], -d[0]]) / L
        for i in range(len(Ps) - 1):
            add_wall_strip(Ps[i], Ps[i + 1], zt[i], zt[i + 1], ground - 0.05, bid, ub + ts[i] * L, ground, nout)
        ub += L

# ============================================================ LoD2 parsing (real geometry)
def parse_lod2(wanted):
    out = {}
    with zipfile.ZipFile(RAW / 'lod2_2613.zip') as z:
        name = [n for n in z.namelist() if n.endswith(f'2613_{SHEET}.gml')][0]
        data = z.read(name)
    def rings(surface):
        res = []
        for pg in surface.iter(GML + 'Polygon'):
            ext = pg.find(GML + 'exterior')
            if ext is None: continue
            rg = lambda r: np.array([list(map(float, p.text.split())) for p in r.iter(GML + 'pos')])
            res.append((rg(ext), [rg(i) for i in pg.findall(GML + 'interior')]))
        return res
    for _, el in etree.iterparse(io.BytesIO(data), tag=B + 'Building'):
        attrs = {a.get('name'): a.findtext(GEN + 'value') for a in el.findall(GEN + 'stringAttribute')}
        bid = attrs.get('buildingId')
        if bid in wanted:
            d = dict(ground=[], roof=[], wall=[])
            for bs in el.findall(B + 'boundedBy'):
                for kind, key in (('GroundSurface', 'ground'), ('RoofSurface', 'roof'), ('WallSurface', 'wall')):
                    for s in bs.findall(B + kind): d[key] += rings(s)
            out[bid] = d
        el.clear()
    return out

# ============================================================ select buildings
comp = json.load(open(WORK / 'buildings_compare.json'))
# pickle written locally by tools/compare_buildings.py (trusted)
cgeoms = {(g['source'], g['id']): g['geom'] for g in pickle.load(open(WORK / 'buildings_compare_geoms.pkl', 'rb'))}
lod_ids = sorted(d['id'] for d in comp if d['source'] == 'lod2' and d['class'] in ('both', 'lod2_only_unmapped_in_osm'))
osm_ids = sorted((d['id'] for d in comp if d['source'] == 'osm' and d['class'] == 'osm_only_confirmed'), key=int)
# candidates visually confirmed on data/preview/crops (orto + nDSM): see report. 63 = ~108 m2 house, 300 = white shed, 283 = small pitched-roof shed/gazebo in garden, 287 = small roofed outbuilding
CAND_IDS = ['cand63', 'cand300', 'cand283', 'cand287']
# construction site: rectangle digitised on the RAW orto 2024 (orto frame); shifted to lidar frame below
CONSTR_ORTO = [(562713.0, 317621.8), (562724.0, 317621.8), (562724.0, 317631.8), (562713.0, 317631.8)]
CONSTR_H = 3.0
lod = parse_lod2(set(lod_ids)); assert len(lod) == len(lod_ids), (len(lod), len(lod_ids))
log('LoD2 parsed', len(lod))
all_fp_for_exclusion = []     # footprints of all buildings (for tree exclusion)
adr = json.load(open(WORK / 'roads_addr.json'))['czaryz_addr_points']
addr_pts = [(f"Czaryż {a['housenumber']}", Point(a['xy_2180'])) for a in adr]

def label_for(poly):
    best = None
    for lab, pt in addr_pts:
        dd = poly.distance(pt)
        if dd <= 40 and (best is None or dd < best[0]): best = (dd, lab)
    return best[1] if best else None

def lod_footprint(d):
    ps = [Polygon(e[:, :2], [h[:, :2] for h in hs]) for e, hs in d['ground']]
    ps = [p if p.is_valid else p.buffer(0) for p in ps if len(p.exterior.coords) >= 4]
    if not ps: ps = [Polygon(e[:, :2]).buffer(0) for e, _ in d['wall'] + d['roof']]
    u = unary_union(ps).buffer(0.02).buffer(-0.02)
    if u.geom_type != 'Polygon': u = max(u.geoms, key=lambda g: g.area)
    return Polygon(u.exterior)

def clean_fp(poly, tol=0.05):
    if poly.geom_type != 'Polygon': poly = max(poly.geoms, key=lambda g: g.area)
    poly = Polygon(poly.exterior).buffer(0)
    if poly.geom_type != 'Polygon': poly = max(poly.geoms, key=lambda g: g.area)
    s = poly.simplify(tol)
    return orient(s if s.geom_type == 'Polygon' and not s.is_empty else poly, 1.0)

def fp_json(poly):
    return [[round(float(x - E0), 2), round(float(-(y - N0)), 2)] for x, y in list(poly.exterior.coords)[:-1]]

def register(bid, source, ident, poly, ground, eave_h, ridge_h, col, extra=None):
    d = dict(i=bid, id=ident, source=source, footprint=fp_json(poly), ground=round(float(ground - H0), 2), eave=round(float(eave_h), 2), ridge=round(float(ridge_h), 2),
             area=round(poly.area, 1), roofRGB=[int(round(v)) for v in col], label=label_for(poly))
    binfo.append(d); all_fp_for_exclusion.append(poly)
    return d


def extend_lod2_gable(roof, fp, others):
    """LoD2 RoofSurfaces end exactly at the wall footprint (no eaves). For simple gable roofs (2 planar rectangular faces sharing the ridge)
    extend both planes: +0.4 m horizontally past the eave, +0.3 m past each gable end. Returns (new roof list, 'extended') or (roof, reason why it was left unchanged)."""
    if len(roof) != 2 or any(len(h) for _, h in roof): return roof, 'not_2_faces_or_has_holes'
    def drop_collinear(r):
        r = np.array(r, float); keep = []
        for i in range(len(r)):
            u, v = r[i] - r[i - 1], r[(i + 1) % len(r)] - r[i]
            if np.linalg.norm(np.cross(u, v)) > 0.02 * max(np.linalg.norm(u) * np.linalg.norm(v), 1e-9) + 1e-6: keep.append(i)
        return [tuple(r[i]) for i in keep]
    faces = [drop_collinear(strip(e)) for e, _ in roof]
    if any(len(f) != 4 for f in faces): return roof, 'face_not_a_quad'
    F = [np.array(f, float) for f in faces]
    # ridge = the shared top edge: the two highest vertices of both faces must coincide pairwise
    tops = []
    for f in F:
        o = np.argsort(-f[:, 2]); tops.append(f[o[:2]])
    if abs(tops[0][:, 2] - tops[0][0, 2]).max() > 0.15 or abs(tops[1][:, 2] - tops[1][0, 2]).max() > 0.15: return roof, 'ridge_not_horizontal'
    if abs(tops[0][0, 2] - tops[1][0, 2]) > 0.15: return roof, 'faces_differ_in_ridge_height'
    r0 = tops[0]; a = r0[1, :2] - r0[0, :2]; L = np.hypot(*a)
    if L < 1.0: return roof, 'ridge_too_short'
    a /= L
    new = []
    for f in F:
        o = np.argsort(-f[:, 2]); ridge_idx, eave_idx = o[:2], o[2:]
        if abs(f[eave_idx, 2][0] - f[eave_idx, 2][1]) > 0.15 or f[ridge_idx, 2][0] - f[eave_idx, 2].max() < 0.3: return roof, 'eave_not_horizontal_or_roof_flat'
        rc = f[ridge_idx, :2].mean(0); ec = f[eave_idx, :2].mean(0)
        d = ec - rc; dl = np.hypot(*d); 
        if dl < 0.5: return roof, 'degenerate_slope'
        dn = d / dl; slope = (f[ridge_idx, 2].mean() - f[eave_idx, 2].mean()) / dl
        # rectangular in (a, dn)?
        pr = (f[ridge_idx, :2] - rc) @ a; pe = (f[eave_idx, :2] - ec) @ a
        if abs(np.sort(pr) - np.sort(pe)).max() > 0.15: return roof, 'not_rectangular'
        g = f.copy(); pc = (f[:, :2] - f[:, :2].mean(0)) @ a
        for i in range(4):
            g[i, :2] += np.sign(pc[i]) * GABLE_OVH * a
            if i in eave_idx: g[i, :2] += dn * EAVE_OVH; g[i, 2] -= EAVE_OVH * slope
        new.append(g)
    ext = unary_union([Polygon(g[:, :2]).buffer(0) for g in new])
    extra = ext.difference(fp.buffer(0.02))
    if others is not None and extra.intersects(others): return roof, 'neighbour_in_the_way'
    return [(np.vstack([g, g[:1]]), []) for g in new], 'extended'

roof_vs_lidar = []; OVH = collections.Counter(); OVH_IDS = []
offs = []     # ground offset stats for LoD2
sunk_fix = 0
for ident in lod_ids:
    d = lod[ident]; bid = len(binfo); fp = clean_fp(lod_footprint(d))
    gz = min(p[2] for e, _ in d['ground'] + d['wall'] for p in e)         # lowest wall/ground point (absolute)
    zs = np.array([p[2] for e, _ in d['roof'] for p in e])
    pts = ring_sample_pts(fp, 1.0); tz = terr(pts[:, 0], pts[:, 1])
    off_min = gz - tz.min(); off_med = gz - float(np.median(tz)); shift = 0.0
    # gross offset fix: whole building sits clearly above/below the terrain -> shift so its base meets the terrain minimum
    if gz - tz.min() > 1.5 or gz - tz.max() < -1.5:
        shift = float(tz.min() - gz); sunk_fix += 1
    zl = sample_grid(nmpt, pts[:, 0], pts[:, 1], order=0); zl = zl[~np.isnan(zl)]
    if len(zl) and len(zs_abs := np.array([p[2] for e, _ in d['roof'] for p in e])): roof_vs_lidar.append(float(zs_abs.max() - np.percentile(zl, 98)))
    offs.append((ident, round(float(off_min), 2), round(float(off_med), 2), round(float(gz - tz.max()), 2), shift))
    if shift:
        for k in ('ground', 'roof', 'wall'):
            d[k] = [(e + [0, 0, shift], [h + [0, 0, shift] for h in hs]) for e, hs in d[k]]
        gz += shift
    col = common_col = sample_orto(fp)
    lin = srgb2lin(col)
    fpp = prep(fp.buffer(0.15))
    oth = unary_union([g for (src_, _), g in cgeoms.items() if src_ in ('osm', 'lod2') and g.intersection(fp).area < 0.5 * min(g.area, fp.area)])
    roof_new, ext_ok = extend_lod2_gable(d['roof'], fp, oth)
    OVH['lod2_' + ('extended' if ext_ok == 'extended' else 'unchanged:' + ext_ok)] += 1
    if ext_ok == 'extended': OVH_IDS.append(ident)
    for e, hs in roof_new: add_roof_poly(strip(e), [strip(h) for h in hs], bid, lin)
    for e, hs in d['wall']: add_wall_poly(strip(e), [strip(h) for h in hs], bid, gz, fpp, fp.buffer(0.0))
    # skirt below the walls where the terrain under the footprint is lower than the base (slope): avoids floating buildings
    tmin = tz.min()
    if gz - tmin > 0.05:
        co = np.array(fp.exterior.coords); ub = 0.0
        for p0, p1 in zip(co[:-1], co[1:]):
            L = np.hypot(*(p1 - p0))
            if L < 0.05: continue
            zlow = float(min(terr(p0[0], p0[1]), terr(p1[0], p1[1]))) - 0.05
            if gz - zlow > 0.02:
                dd = p1 - p0; nout = np.array([dd[1], -dd[0]]) / L
                add_wall_strip(p0, p1, gz, gz, min(zlow, gz), bid, ub, gz, nout)
            ub += L
    register(bid, 'lod2', ident, fp, gz, (zs.min() - gz) if len(zs) else 0, (zs.max() - gz) if len(zs) else 0, col)
log('LoD2 built; gross-offset shifts applied:', sunk_fix)

fit_models = collections.Counter(); fits = []
def lidar_building(source, ident, poly):
    global fit_models
    bid = len(binfo); poly = clean_fp(poly, 0.12)
    pts = ring_sample_pts(poly, 1.0); ground = float(terr(pts[:, 0], pts[:, 1]).min())
    fit = fit_roof(poly, ground); fit_models[fit['model']] += 1
    col = sample_orto(poly)
    others = unary_union([g for (src_, _), g in cgeoms.items() if src_ in ('osm', 'lod2') and g.intersection(poly).area < 0.5 * min(g.area, poly.area)] + [g for g in all_fp_for_exclusion if g.intersection(poly).area < 0.5 * min(g.area, poly.area)])
    rpoly = overhang_outline(poly, fit, others); OVH['lidar'] += 1
    build_generated(bid, poly, ground, fit, srgb2lin(col), rpoly=rpoly)
    fits.append((ident, fit['model'], fit['n'], None if fit['mse'] is None else round(fit['mse'], 3), round(fit['eave'] - ground, 2), round(fit['ridge'] - ground, 2)))
    return register(bid, source, ident, poly, ground, fit['eave'] - ground, fit['ridge'] - ground, col)
osm_poly = {str(b['id']): b['geom'] for b in common.osm_buildings()}
for ident in osm_ids:
    p = osm_poly[ident]
    lidar_building('osm_lidar', 'osm_' + ident, p if p.geom_type == 'Polygon' else max(p.geoms, key=lambda g: g.area))
for cid in CAND_IDS:
    g = cgeoms[('candidate', cid)]
    mrr = g.minimum_rotated_rectangle
    lidar_building('lidar', cid, mrr)
# construction site
sh = lambda p: (p[0] - OSHIFT_E, p[1] - OSHIFT_N)
cpoly = orient(Polygon([sh(p) for p in CONSTR_ORTO]), 1.0)
bid = len(binfo); pts = ring_sample_pts(cpoly, 1.0); cg = float(terr(pts[:, 0], pts[:, 1]).min())
build_generated(bid, cpoly, cg, dict(model='flat', c=np.array(cpoly.centroid.coords[0]), a=np.array([1.0, 0]), b=np.array([0, 1.0]), hl=1, hw=1, top=cg + CONSTR_H, eave=cg + CONSTR_H, ridge=cg + CONSTR_H), None, with_roof=False, wall_top=cg + CONSTR_H)
register(bid, 'construction', 'construction_1', cpoly, cg, CONSTR_H, CONSTR_H, [170, 170, 170])
# survey-only house (not in LoD2/BDOT): single-storey, hipped anthracite roof, under construction in 2024. Outline digitised on the raw orto (orto frame, then shifted)
S1001_C = (563021.8, 317479.9); S1001_A = np.array([0.82, -0.57]); S1001_A /= np.linalg.norm(S1001_A); S1001_B = np.array([-S1001_A[1], S1001_A[0]]); S1001_HL, S1001_HW = 6.7, 6.4
c1001 = np.array([S1001_C[0] - OSHIFT_E, S1001_C[1] - OSHIFT_N])
poly1001 = orient(Polygon([tuple(c1001 + p * S1001_A + q * S1001_B) for p, q in ((-S1001_HL, -S1001_HW), (S1001_HL, -S1001_HW), (S1001_HL, S1001_HW), (-S1001_HL, S1001_HW))]), 1.0)
bid = len(binfo); pts = ring_sample_pts(poly1001, 1.0); g1001 = float(terr(pts[:, 0], pts[:, 1]).min())
fit1001 = dict(model='hipped', c=c1001, a=S1001_A, b=S1001_B, hl=S1001_HL, hw=S1001_HW, eave=g1001 + 2.9, ridge=g1001 + 5.9, n=0, mse=None)
build_generated(bid, poly1001, g1001, fit1001, srgb2lin(np.array([52.0, 55.0, 58.0])), rpoly=overhang_outline(poly1001, fit1001, unary_union(all_fp_for_exclusion)))
register(bid, 'survey', 'survey_1001', poly1001, g1001, 2.9, 5.9, [52, 55, 58])
log('buildings', len(binfo), 'fit models', dict(fit_models))

# write GLB + json
wa, wi = walls.arrays(); ra, ri = roofs.arrays()
glbwrite.write_glb(OUT / 'buildings.glb', [dict(name='walls', material=0, attrs=wa, indices=wi), dict(name='roofs', material=1, attrs=ra, indices=ri)],
                   [dict(name='wall', pbrMetallicRoughness=dict(baseColorFactor=[0.85, 0.82, 0.76, 1], metallicFactor=0, roughnessFactor=0.95), doubleSided=True),
                    dict(name='roof', pbrMetallicRoughness=dict(baseColorFactor=[1, 1, 1, 1], metallicFactor=0, roughnessFactor=0.85), doubleSided=True)])
json.dump(binfo, open(OUT / 'buildings.json', 'w'), separators=(',', ':'), ensure_ascii=False)
log('GLB written', walls.tris, 'wall tris', roofs.tris, 'roof tris')

# ============================================================ trees
tw = 1.0
ndsm = np.clip(nmpt - nmt, 0, None); ndsm = np.nan_to_num(ndsm, nan=0.0)
excl = list(all_fp_for_exclusion) + [cgeoms[k] for k in cgeoms if k[0] == 'candidate' and
       next(d for d in comp if d['id'] == k[1] and d['source'] == 'candidate')['class'] == 'candidate_building']
excl += [p for k, p in cgeoms.items() if k[0] in ('osm', 'lod2')]            # all mapped footprints, incl. doubtful ones
ex_poly = unary_union([p.buffer(1.5) for p in excl] + [ln.buffer(r['width'] / 2 + 0.3) for ln, r in road_lines] + [cpoly.buffer(3.0)])   # + construction site (cleared in the 2024 orto) + 3 m
ex_mask = features.rasterize([(ex_poly, 1)], out_shape=nmt.shape, transform=T, fill=0, dtype='uint8', all_touched=True).astype(bool)
inb = np.zeros(nmt.shape, bool)
ra0, ca0 = int((T.f - EXT_N1) / -T.e), int((EXT_E0 - T.c) / T.a); ra1, ca1 = int((T.f - EXT_N0) / -T.e) + 1, int((EXT_E1 - T.c) / T.a) + 1
inb[ra0:ra1, ca0:ca1] = True
osm_trees = []
for e in common.load_osm():
    if e['type'] == 'node' and e.get('tags', {}).get('natural') == 'tree':
        E_, N_ = common.T_FWD.transform(e['lon'], e['lat'])
        if EXT_E0 <= E_ <= EXT_E1 and EXT_N0 <= N_ <= EXT_N1:
            hsm = float(sample_grid(ndsm, E_, N_)); osm_trees.append((E_, N_, max(hsm, 6.0), 2.5))
# landuse=forest (ways + multipolygon relations; no leaf_type tags exist in the data) -> mild conifer prior
def osm_forest_polys():
    from shapely.ops import polygonize
    out = []
    for e in common.load_osm():
        if e.get('tags', {}).get('landuse') != 'forest': continue
        if e['type'] == 'way': out.append(common.osm_poly(e))
        elif e['type'] == 'relation':
            ll = lambda m: LineString(list(zip(*common.T_FWD.transform([q['lon'] for q in m['geometry']], [q['lat'] for q in m['geometry']]))))
            outer = unary_union([ll(m) for m in e['members'] if m['role'] == 'outer' and len(m.get('geometry', [])) > 1])
            pg = unary_union(list(polygonize(outer))) if not outer.is_empty else None
            if pg is None or pg.is_empty: continue
            inner = [Polygon(ll(m)) for m in e['members'] if m['role'] == 'inner' and len(m.get('geometry', [])) > 3]
            out.append(pg.difference(unary_union(inner)) if inner else pg)
    return [g for g in out if g is not None and not g.is_empty]
forest_polys = osm_forest_polys()
forest_mask = features.rasterize([(g, 1) for g in forest_polys], out_shape=nmt.shape, transform=T, fill=0, dtype='uint8').astype(bool)
TR = treemod.detect_trees(ndsm, T, ~ex_mask & inb, orto=np.moveaxis(ORTO, 0, -1), orto_origin=(EXT_E0, EXT_N1), forest=forest_mask, osm_trees=osm_trees)
tE, tN, th, tr_, tk = TR['E'], TR['N'], TR['h'], TR['r'], TR['kind']
if os.environ.get('TREE_DEBUG'): np.save(os.environ['TREE_DEBUG'], np.c_[tE, tN, th, tr_, tk, TR['diag']['F']])
assert not any(cpoly.buffer(3.0).contains(Point(a_, b_)) for a_, b_ in zip(tE, tN)), 'tree inside construction site + 3 m'
tr = np.array([[E_ - E0, terr(E_, N_) - H0, -(N_ - N0), h_, r_, k_] for E_, N_, h_, r_, k_ in zip(tE, tN, th, tr_, tk)], '<f4')
(OUT / 'trees.bin').write_bytes(tr.tobytes())
pp = np.c_[tE, tN]; d2 = cKDTree(pp).query(pp, 2)[0][:, 1]
STATS['trees'] = dict(count=len(tr), by_kind=dict(deciduous=int((tk == 0).sum()), conifer=int((tk == 1).sum())), osm_nodes=len(osm_trees), min_spacing=round(float(d2.min()), 2),
                      nn_spacing_median=round(float(np.median(d2)), 2), mean_h=round(float(tr[:, 3].mean()), 1), mean_crown=round(float(tr[:, 4].mean()), 2),
                      mean_h_by_kind=[round(float(tr[tk == k, 3].mean()), 1) for k in (0, 1) if (tk == k).any()],
                      mean_crown_by_kind=[round(float(tr[tk == k, 4].mean()), 2) for k in (0, 1) if (tk == k).any()],
                      in_forest_polygons=int(TR['diag'].get('in_forest', 0)), conifer_in_forest=int(TR['diag'].get('conifer_in_forest', 0)), conifer_outside_forest=int(TR['diag'].get('conifer_outside', 0)), outside_forest=int(TR['diag'].get('outside', 0)), **{k: int(v) for k, v in TR['diag'].items() if k in ('raw_maxima', 'after_nms', 'gap_filled')},
                      canopy_area_ha=round(float((ndsm[inb] > 3).sum() / 1e4), 1), crown_area_over_canopy=round(float(np.pi * (tr[:, 4] ** 2).sum() / (ndsm[inb] > 3).sum()), 2),
                      construction_trees_removed_note='crown centres within site + 3 m are excluded')
log('trees', STATS['trees'])

# ============================================================ terrain textures (de-shadowed orto): low 2048, 2x2 native tiles, legacy 4096
sun = json.load(open(WORK / 'sun.json')); SUN_AZ, SUN_EL = sun['az'], sun['el']
S1m, G1m, _orto1m, _ = deshadow.load_1m()                    # NMPT / NMT on the 1 m grid aligned with the orto pixel grid
assert _orto1m.shape == ORTO.shape[1:] + (3,) and np.array_equal(_orto1m[::997, ::991], np.moveaxis(ORTO, 0, -1)[::997, ::991])
del _orto1m
roof_mask = features.rasterize([(g.buffer(0.3), 1) for g in all_fp_for_exclusion + [cpoly]], out_shape=ORTO.shape[1:], transform=OTR, fill=0, dtype='uint8', all_touched=True).astype(bool)
ORTO_DS = deshadow.deshadow(np.moveaxis(ORTO, 0, -1), S1m, G1m, SUN_AZ, SUN_EL, nofix_mask=roof_mask)
del S1m, G1m
Hf, Wf = ORTO_DS.shape[:2]; img = Image.fromarray(ORTO_DS)
def save_jpg(im, name, q): im.save(OUT / name, quality=q, optimize=True); return im.size
t_low = save_jpg(img.resize((2048, int(round(2048 * Hf / Wf))), Image.LANCZOS), 'terrain_ortho_2048.jpg', 82)
t_leg = save_jpg(img.resize((4096, int(round(4096 * Hf / Wf))), Image.LANCZOS), 'terrain_ortho.jpg', 85)
assert Hf % 2 == 0 and Wf % 2 == 0
th_, tw_ = Hf // 2, Wf // 2; tiles = []
for r_ in range(2):
    for c_ in range(2):
        nm = f'terrain_ortho_r{r_}c{c_}.jpg'; tiles.append(nm)
        assert max(th_, tw_) <= 4096
        save_jpg(Image.fromarray(np.ascontiguousarray(ORTO_DS[r_ * th_:(r_ + 1) * th_, c_ * tw_:(c_ + 1) * tw_])), nm, 85)   # exact crops of one pixel grid: seams are continuous
STATS['textures'] = dict(low=t_low, legacy=t_leg, tile=(tw_, th_), sun=dict(az=SUN_AZ, el=SUN_EL), m_per_px=px)
log('textures', STATS['textures'])
del ORTO_DS, img

# ============================================================ places, spawn, meta
places = dict(addresses=[dict(label=lab, x=round(float(pt.x - E0), 2), z=round(float(-(pt.y - N0)), 2)) for lab, pt in addr_pts], places=[])
for e in common.load_osm():
    if e['type'] == 'node' and 'place' in e.get('tags', {}) and 'name' in e['tags']:
        E_, N_ = common.T_FWD.transform(e['lon'], e['lat'])
        if EXT_E0 <= E_ <= EXT_E1 and EXT_N0 <= N_ <= EXT_N1:
            places['places'].append(dict(name=e['tags']['name'], x=round(float(E_ - E0), 2), z=round(float(-(N_ - N0)), 2)))
json.dump(places, open(OUT / 'places.json', 'w'), ensure_ascii=False, separators=(',', ':'))
# spawn: nearest densified road vertex to the origin (E0,N0); yaw along the road (towards the bbox centre side)
allv = np.vstack([np.c_[r['E'], r['N'], np.full(len(r['E']), k)] for k, r in enumerate(roads)])
dd = np.hypot(allv[:, 0] - E0, allv[:, 1] - N0); j = int(dd.argmin()); k = int(allv[j, 2]); rd = roads[k]
ii = int(np.where(np.arange(len(allv))[allv[:, 2] == k] == j)[0][0]); n = len(rd['E'])
a_, b_ = max(ii - 1, 0), min(ii + 1, n - 1)
tx, ty_ = rd['E'][b_] - rd['E'][a_], rd['N'][b_] - rd['N'][a_]             # tangent in E,N
cx_, cy_ = bbox['minx'] / 2 + bbox['maxx'] / 2 - E0, bbox['miny'] / 2 + bbox['maxy'] / 2 - N0
if tx * cx_ + ty_ * cy_ < 0: tx, ty_ = -tx, -ty_
# forward vector in local frame = (tx, -ty); three.js yaw about +y with yaw=0 looking to -z (north): forward = (-sin yaw, -cos yaw) in (x,z) -> yaw = atan2(-fx, -fz)
fx, fz = tx, -ty_; yaw = math.atan2(-fx, -fz)
spawn = dict(x=round(float(rd['E'][ii] - E0), 2), z=round(float(-(rd['N'][ii] - N0)), 2), yaw=round(yaw, 4))
meta = dict(origin=dict(E0=E0, N0=N0, H0=H0, crs='EPSG:2180'),
            bounds=dict(minX=int(x0), maxX=int(x0 + (cols - 1) * CELL), minZ=int(z0), maxZ=int(z0 + (rows - 1) * CELL)),
            terrain=dict(heights='terrain_h.f32', cols=cols, rows=rows, cell=CELL, x0=int(x0), z0=int(z0), texture='terrain_ortho.jpg',
                         textures=dict(low='terrain_ortho_2048.jpg', high=dict(cols=2, rows=2, files=tiles))),
            spawn=spawn, trees=dict(stride=6),
            files=dict(buildings='buildings.glb', buildingsInfo='buildings.json', roads='roads.json', trees='trees.bin', places='places.json'),
            attribution='Dane: GUGiK (geoportal.gov.pl), © OpenStreetMap contributors',
            generated=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'))
json.dump(meta, open(OUT / 'meta.json', 'w'), ensure_ascii=False, indent=1)

# ============================================================ v3: BDOT10k enrichment (building function/floors, road surface, spawn at the remiza, objects.json)
import bdot_enrich
bd_stats, binfo_v3, roads_v3 = bdot_enrich.apply(OUT, E0, N0, H0, TERR_BOX)
spawn, sp_info = bdot_enrich.spawn_at_remiza(binfo_v3, roads_v3, OUT / 'trees.bin', meta)
meta['spawn'] = spawn; meta['landmarks'] = [sp_info['landmark']]; meta['files']['objects'] = 'objects.json'
meta['attribution'] += ', BDOT10k (GUGiK)'
json.dump(meta, open(OUT / 'meta.json', 'w'), ensure_ascii=False, indent=1)
STATS['bdot'] = dict(bd_stats, spawn_info=sp_info)
log('bdot', STATS['bdot'])

# ============================================================ v4: street-level survey (private notes in data/survey, only derived attributes are written): look, fences.json, props.json
import survey
if survey.SURVEY.exists():
    STATS['survey'] = survey.apply(OUT, E0, N0)
    log('survey', STATS['survey'])
else:
    log('data/survey/streetview.json missing: v4 survey layer skipped (game falls back to the v3 look)')

# ============================================================ stats
o = np.array([[a[1], a[2], a[3]] for a in offs])
STATS['lod2_roof_max_minus_lidar_p98'] = dict(median=round(float(np.median(roof_vs_lidar)), 2), p10=round(float(np.percentile(roof_vs_lidar, 10)), 2), p90=round(float(np.percentile(roof_vs_lidar, 90)), 2))
STATS['ground_offset_lod2'] = dict(n=len(offs), base_minus_terrain_min=dict(min=float(o[:, 0].min()), median=float(np.median(o[:, 0])), max=float(o[:, 0].max())),
                                   base_minus_terrain_median=dict(min=float(o[:, 1].min()), median=float(np.median(o[:, 1])), max=float(o[:, 1].max())),
                                   floating_gt_0p3=int((o[:, 0] > 0.3).sum()), sunk_gt_0p3_below_terrain_median=int((o[:, 1] < -0.3).sum()), shifted_gross=sunk_fix)
STATS['buildings'] = dict(total=len(binfo), by_source=dict(collections.Counter(b['source'] for b in binfo)), wall_tris=walls.tris, roof_tris=roofs.tris,
                          roof_models_lidar=dict(fit_models), labelled=sum(b['label'] is not None for b in binfo))
STATS['spawn'] = spawn
STATS['overhangs'] = dict(OVH, eave_m=EAVE_OVH, gable_m=GABLE_OVH, lod2_extended_ids=OVH_IDS)
STATS['candidates_included'] = CAND_IDS
STATS['files'] = {p.name: p.stat().st_size for p in sorted(OUT.iterdir())}
STATS['total_bytes'] = sum(STATS['files'].values())
json.dump(STATS, open(WORK / 'build_stats.json', 'w'), indent=1)
json.dump(dict(offsets=offs, fits=fits), open(WORK / 'build_details.json', 'w'))
print(json.dumps(STATS, indent=1))
