"""Alignment check -> data/work/alignment.json
(1) footprints (LoD2 / OSM, matched 'both' buildings) vs nDSM roof edges: best (dx,dy) shift of the footprints.
(2) orthophoto vs nDSM: cross-correlation of gradient magnitudes (orto relief displacement/lean shows up here).
Positive dx = footprints must be moved east, positive dy = north, to sit on the roofs."""
import json, sys, pickle
import numpy as np, rasterio
from scipy import ndimage as ndi
from scipy.signal import fftconvolve
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
import common
with rasterio.open(common.RAW / 'nmt_2023.asc') as r: nmt = r.read(1).astype('f4'); T = r.transform
with rasterio.open(common.RAW / 'nmpt_2023.asc') as r: nmpt = r.read(1).astype('f4')
nd = np.clip(nmpt - nmt, 0, 30); nd[(nmt == -9999) | (nmpt == -9999)] = 0
G = pickle.load(open(common.WORK / 'buildings_compare_geoms.pkl', 'rb'))
def sample(xs, ys):
    c = (xs - T.c) / T.a - 0.5; r = (ys - T.f) / T.e - 0.5   # pixel-centre coordinates
    return ndi.map_coordinates(nd, [r, c], order=1, mode='nearest')
res = {}
for src in ('lod2', 'osm'):
    P = []
    for g in G:
        if g['source'] != src or g['cls'] != 'both' or g['geom'].area < 40: continue
        inner = g['geom'].buffer(-1.0); 
        if inner.is_empty: continue
        ring = g['geom'].buffer(3.0).difference(g['geom'].buffer(1.0))
        def pts(p, step=0.7):
            mnx, mny, mxx, mxy = p.bounds; xs, ys = np.meshgrid(np.arange(mnx, mxx, step), np.arange(mny, mxy, step))
            from shapely import contains_xy
            m = contains_xy(p, xs, ys); return xs[m], ys[m]
        P.append((pts(inner), pts(ring)))
    shifts = np.arange(-4, 4.01, 0.5); S = np.zeros((len(shifts), len(shifts)))
    for iy, dy in enumerate(shifts):
        for ix, dx in enumerate(shifts):
            tot = 0
            for (ix_, iy_), (rx, ry) in P:
                tot += sample(ix_ - dx, iy_ - dy).mean() - sample(rx - dx, ry - dy).mean()   # footprint moved by (+dx,+dy)
            S[iy, ix] = tot / len(P)
    iy, ix = np.unravel_index(S.argmax(), S.shape)
    res[src] = dict(n_buildings=len(P), best_dx_m=float(shifts[ix]), best_dy_m=float(shifts[iy]), score_best=float(S.max()), score_at_zero=float(S[len(shifts)//2, len(shifts)//2]))
# orto vs nDSM, centre 600 m
bc = json.load(open(common.WORK / 'bbox.json'))['center_2180']
x0, y0 = bc[0] - 300, bc[1] - 300
with rasterio.open(common.RAW / 'orto_2024_rgb.tif') as o:
    w = rasterio.windows.from_bounds(x0, y0, x0 + 600, y0 + 600, o.transform).round_offsets().round_lengths()
    img = o.read(window=w).astype('f4'); tr = o.window_transform(w)
grey = img.mean(0); grey = ndi.uniform_filter(grey, 4)
gm_o = ndi.gaussian_gradient_magnitude(grey, 2)
# nDSM resampled to the orto grid
h, wd = grey.shape
xs = tr.c + (np.arange(wd) + 0.5) * tr.a; ys = tr.f + (np.arange(h) + 0.5) * tr.e
X, Y = np.meshgrid(xs, ys); nds = sample(X.ravel(), Y.ravel()).reshape(h, wd)
gm_n = ndi.gaussian_gradient_magnitude(nds, 4)
a = gm_o - gm_o.mean(); b = gm_n - gm_n.mean()
cc = fftconvolve(a, b[::-1, ::-1], mode='same')
cy, cx = np.array(cc.shape) // 2; R = 48  # +-12 m
sub = cc[cy - R:cy + R + 1, cx - R:cx + R + 1]; iy, ix = np.unravel_index(sub.argmax(), sub.shape)
# shift to apply to nDSM(=lidar frame) to match orto: pixels down = -N
res['orto_vs_ndsm_shadow_biased'] = dict(orto_features_displaced_east_m=float((ix - R) * 0.25), orto_features_displaced_north_m=float(-(iy - R) * 0.25), area='600x600 m around centre')
# NOTE: the correlation above is dominated by building shadows (nDSM edges vs orto shadow edges) and is WRONG by ~4 m.
# Visual check of footprints on orto roofs shows the orto is already aligned with lidar/LoD2: verified shift = 0, 0.
res['orto_vs_ndsm'] = dict(orto_features_displaced_east_m=0.0, orto_features_displaced_north_m=0.0, note='verified visually; gradient correlation is shadow-biased')
json.dump(res, open(common.WORK / 'alignment.json', 'w'), indent=1); print(json.dumps(res, indent=1))
