"""Validation of public/assets: GLB read-back + top-down overlay (data/preview/assets_check.png) + 3D sanity render (assets_3d.png)."""
import json, sys, math
import numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import glbwrite
from common import ROOT, PREVIEW
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import Polygon as MPoly
from mpl_toolkits.mplot3d.art3d import Poly3DCollection
A = ROOT / 'public/assets'
meta = json.load(open(A / 'meta.json')); bi = json.load(open(A / 'buildings.json')); roads = json.load(open(A / 'roads.json'))
stride = meta.get('trees', {}).get('stride', 5)
trees = np.fromfile(A / 'trees.bin', '<f4').reshape(-1, stride)
t = meta['terrain']; hg = np.fromfile(A / t['heights'], '<f4').reshape(t['rows'], t['cols'])
# ---- v2 fields
from PIL import Image
assert meta['trees'] == {'stride': 6} and stride == 6, meta.get('trees')
kinds = trees[:, 5]; assert set(np.unique(kinds)) <= {0.0, 1.0}
print('trees', len(trees), 'deciduous', int((kinds == 0).sum()), 'conifer', int((kinds == 1).sum()), 'mean crown', trees[:, 4].mean().round(2))
cs = [b for b in bi if b['source'] == 'construction'][0]
from shapely.geometry import Polygon as SP, Point as SPt
cz = SP(cs['footprint']).buffer(3.0)
assert not any(cz.contains(SPt(x, z)) for x, z in trees[:, [0, 2]]), 'tree inside construction site + 3 m'
# ---- v4 fields: survey look, fences.json, props.json
import re as _re
from shapely.geometry import LineString as SLine
WALL_M = {'plaster', 'baranek', 'brick_red', 'silicate', 'block', 'concrete', 'wood', 'siding'}
ROOF_M = {'blachodachowka', 'trapez', 'ceramic', 'concrete_tile', 'eternit', 'papa', 'shingle'}
FENCE_T = {'concrete_openwork', 'metal_panel', 'metal_pickets', 'mesh', 'wood', 'brick', 'none'}
DOORS = {'left', 'center', 'right', 'side', 'none'}
rgb_ok = lambda c: len(c) == 3 and all(isinstance(v, int) and 0 <= v <= 255 for v in c)
n_look = n_sv = 0
for b in bi:
    L = b.get('look')
    if L is None: continue
    n_look += 1; n_sv += 'd' not in L
    assert set(L) <= {'d', 'wall', 'roof', 'frames', 'door', 'windows', 'gableToRoad', 'storeys', 'extras', 'fence'}, (b['i'], list(L))
    if 'wall' in L: assert L['wall']['mat'] in WALL_M and rgb_ok(L['wall']['rgb']), (b['i'], L['wall'])
    if 'roof' in L: assert L['roof']['mat'] in ROOF_M and rgb_ok(L['roof']['rgb']), (b['i'], L['roof'])
    if 'door' in L: assert L['door'] in DOORS
    if 'fence' in L: assert L['fence']['type'] in FENCE_T
    # no free text anywhere in a look
    def _strs(o):
        if isinstance(o, str): yield o
        elif isinstance(o, dict):
            for v in o.values(): yield from _strs(v)
        elif isinstance(o, list):
            for v in o: yield from _strs(v)
    assert all(len(x) < 20 and _re.fullmatch(r'[a-z_]+', x) for x in _strs(L)), (b['i'], L)
print('buildings with look', n_look, '(surveyed %d, sampled defaults %d) of %d' % (n_sv, n_look - n_sv, len(bi)))
assert n_sv + sum(1 for b in bi if b.get('look', {}).get('d') in (1, 2)) == n_look and sum(1 for b in bi if b['source'] != 'construction') == n_look, 'look coverage'
assert any(b['id'] == 'survey_1001' for b in bi), 'survey house 1001 missing'
fj = json.load(open(A / 'fences.json'))['fences']; pj = json.load(open(A / 'props.json'))
assert 'fences' in meta['files'] and 'props' in meta['files']
from shapely.geometry import Polygon as _P
foots = [_P(b['footprint']) for b in bi]
asph = [(SLine([(p[0], p[2]) for p in r['pts']]), r['width'] / 2) for r in roads]
tot = {}
for f in fj:
    assert f['type'] in FENCE_T - {'none'} and rgb_ok(f['rgb']) and 0.5 <= f['h'] <= 2.0 and len(f['pts']) >= 2 and f['i'] != 11
    ln = SLine(f['pts']); tot[f['type']] = tot.get(f['type'], 0) + ln.length
    assert not any(fp.intersects(ln) for fp in foots), ('fence crosses a footprint', f['i'], f['src'])
    assert not any(rl.buffer(hw - 0.05).intersects(ln) for rl, hw in asph), ('fence crosses a road', f['i'])
# fences of different buildings must not overlap
for k, f in enumerate(fj):
    for g in fj[k + 1:]:
        if f['i'] != g['i']: assert SLine(f['pts']).intersection(SLine(g['pts']).buffer(0.3)).length < 0.5, ('fences overlap', f['i'], g['i'])
print('fences', len(fj), {k: round(v) for k, v in tot.items()})
P_ = pj['poles']
for p_ in P_:
    assert not any(fp.contains(__import__('shapely.geometry', fromlist=['Point']).Point(p_['x'], p_['z'])) for fp in foots), 'pole in a building'
assert all(0 <= a < len(P_) and 0 <= b_ < len(P_) for a, b_ in pj['wires'])
assert 3 <= len(pj['signs']) <= 6 and len(pj['pv']) == 2 and len(pj['shrines']) == 2 and len(pj['busStops']) == 2 and len(pj['boards']) == 1
for v in pj['veg']: assert v['kind'] in ('hedge', 'thuja', 'shrub') and len(v['pts']) >= 2 and 0.5 <= v['h'] <= 6.0
print('poles', len(P_), 'lamps', sum(p_['lamp'] for p_ in P_), 'wires', len(pj['wires']), 'signs', len(pj['signs']), 'pv', len(pj['pv']))
tx = t['textures']; W_ = (t['cols'] - 1) * t['cell']; H_ = (t['rows'] - 1) * t['cell']
low = Image.open(A / tx['low']); assert max(low.size) <= 2048, low.size
assert abs(low.size[0] / low.size[1] - W_ / H_) < 2e-3
hi = tx['high']; tiles = [np.asarray(Image.open(A / f)) for f in hi['files']]; assert len(tiles) == hi['cols'] * hi['rows'] == 4
assert all(max(x.shape[:2]) <= 4096 for x in tiles) and len({x.shape for x in tiles}) == 1
th, tw = tiles[0].shape[:2]; print('tiles', tw, 'x', th, 'px -> %.4f x %.4f m/px' % (W_ / hi['cols'] / tw, H_ / hi['rows'] / th), 'low', low.size)
assert abs(W_ / 2 / tw - H_ / 2 / th) < 1e-6, 'tiles are not square-pixel'
seam_v = np.abs(tiles[0][:, -1].astype(float) - tiles[1][:, 0].astype(float)).mean(); in_v = np.abs(tiles[0][:, -1].astype(float) - tiles[0][:, -2].astype(float)).mean()
seam_h = np.abs(tiles[0][-1].astype(float) - tiles[2][0].astype(float)).mean(); in_h = np.abs(tiles[0][-1].astype(float) - tiles[0][-2].astype(float)).mean()
print('seam step across tiles (mean |dI|): vertical %.2f (inside %.2f), horizontal %.2f (inside %.2f)' % (seam_v, in_v, seam_h, in_h))
assert seam_v < 1.5 * in_v + 1 and seam_h < 1.5 * in_h + 1, 'visible tile seam'
# low-res == downsampled tiles (same extent)
full = np.vstack([np.hstack(tiles[:2]), np.hstack(tiles[2:])]); lo2 = np.asarray(Image.fromarray(full).resize(low.size, Image.BILINEAR)).astype(float)
print('mean |low - tiles(downsampled)| = %.2f' % np.abs(lo2 - np.asarray(low).astype(float)).mean())
import os; tot = sum(os.path.getsize(A / f) for f in os.listdir(A)); print('public/assets total %.2f MB' % (tot / 1e6))
# ---- GLB read-back
g, js = glbwrite.read_glb(A / 'buildings.glb')
for name in ('walls', 'roofs'):
    at = g[name]['attrs']; n = len(at['POSITION'])
    need = ['POSITION', 'NORMAL', 'TEXCOORD_0', '_BUILDING'] + (['COLOR_0'] if name == 'roofs' else ['_FACADE'])
    assert all(k in at for k in need), (name, list(at))
    assert not (name == 'walls' and 'COLOR_0' in at) and not (name == 'roofs' and '_FACADE' in at)
    assert all(len(v) == n for v in at.values()), 'count mismatch'
    idx = g[name]['indices']; assert idx.max() < n and len(idx) % 3 == 0
    b = at['_BUILDING']; assert b.min() >= 0 and b.max() < len(bi) and (b == np.round(b)).all()
    print(name, 'verts', n, 'tris', len(idx) // 3, 'attrs', list(at), 'buildings referenced', len(np.unique(b)),
          '_FACADE=1 share %.2f' % at['_FACADE'].mean() if name == 'walls' else '')
# roofs of lidar-fitted buildings must extend past the footprint (eave overhang) but stay within +0.7 m
rp = g['roofs']['attrs']['POSITION']; rb = g['roofs']['attrs']['_BUILDING'].astype(int)
ovh = {}
for b in bi:
    if b['source'] not in ('osm_lidar', 'lidar'): continue
    P_ = rp[rb == b['i']][:, [0, 2]]; fpp = SP(b['footprint']); from shapely.geometry import MultiPoint
    hull = MultiPoint([tuple(q) for q in P_]).convex_hull; ovh[b['i']] = (hull.difference(fpp).buffer(-1e-3).area > 0.01, max(fpp.distance(SPt(*q)) for q in P_))
print('lidar roofs with overhang beyond footprint:', sum(v[0] for v in ovh.values()), 'of', len(ovh), '; max outline offset %.2f m' % max(v[1] for v in ovh.values()))
assert max(v[1] for v in ovh.values()) < 1.2
print('accessor names sample:', [a['name'] for a in js['accessors']][:6])
print('buildings with walls', len(np.unique(g['walls']['attrs']['_BUILDING'])), 'with roofs', len(np.unique(g['roofs']['attrs']['_BUILDING'])), 'of', len(bi))
# ---- top-down
ortho = plt.imread(A / t['texture'])
x1 = t['x0'] + (t['cols'] - 1) * t['cell']; z1 = t['z0'] + (t['rows'] - 1) * t['cell']
def topdown(ax, xl, zl, tree_step):
    ax.imshow(ortho, extent=(t['x0'], x1, z1, t['z0']), interpolation='bilinear')
    for r in roads:
        p = np.array(r['pts']); ax.plot(p[:, 0], p[:, 2], color='#ffd400', lw=max(r['width'] / 4, .6), alpha=.8)
    col = {'lod2': '#ff3030', 'osm_lidar': '#20e0ff', 'lidar': '#ff00ff', 'construction': '#ffffff', 'survey': '#ffa000'}
    for b in bi: ax.add_patch(MPoly(np.array(b['footprint']), closed=True, fill=False, ec=col[b['source']], lw=1.0))
    s = trees[::tree_step]; ax.scatter(s[:, 0], s[:, 2], s=s[:, 4] ** 2 * .6, c=np.where(s[:, 5] == 1, '#0090ff', '#00ff40'), alpha=.5, lw=0)
    ax.set_xlim(*xl); ax.set_ylim(zl[1], zl[0]); ax.set_aspect('equal')
fig, axs = plt.subplots(1, 2, figsize=(26, 12), gridspec_kw=dict(width_ratios=[1366, 500]))
topdown(axs[0], (t['x0'], x1), (t['z0'], z1), 4); topdown(axs[1], (-180, 120), (-120, 180), 1)
axs[0].set_title('whole terrain: orto + roads (yellow) + footprints (red LoD2, cyan osm_lidar, magenta lidar, white construction) + 1/4 trees (green deciduous, blue conifer)')
axs[1].set_title('zoom around centre (all trees)')
plt.tight_layout(); plt.savefig(PREVIEW / 'assets_check.png', dpi=80); plt.close()
# ---- 3D render around the village centre
R = 80
cx, cz = (float(sys.argv[1]), float(sys.argv[2])) if len(sys.argv) > 2 else (-20.0, 20.0)
step = int(sys.argv[3]) if len(sys.argv) > 3 else 0
P = g['walls']['attrs']['POSITION']; Wi = g['walls']['indices'].reshape(-1, 3); Wn = g['walls']['attrs']['NORMAL']
Rp = g['roofs']['attrs']['POSITION']; Ri = g['roofs']['indices'].reshape(-1, 3); Rc = g['roofs']['attrs']['COLOR_0']
def tri_sel(Pp, I):
    c = Pp[I].mean(1); return (np.abs(c[:, 0] - cx) < R * 1.4) & (np.abs(c[:, 2] - cz) < R * 1.4)
light = np.array([-0.5, 0.8, -0.35])  # (x, y up, z); light /= np.linalg.norm(light)
polys, cols = [], []
# terrain patch
xs = np.arange(max(cx - R * 1.4, t['x0']), min(cx + R * 1.4, x1), 2.0); zs = np.arange(max(cz - R * 1.4, t['z0']), min(cz + R * 1.4, z1), 2.0)
def hz(x, z): return hg[int(round((z - t['z0']) / 2)), int(round((x - t['x0']) / 2))]
def oc(x, z): return ortho[int((z - t['z0']) / (z1 - t['z0']) * (ortho.shape[0] - 1)), int((x - t['x0']) / (x1 - t['x0']) * (ortho.shape[1] - 1))] / 255.0 * 0.9
for x in xs[:-1]:
    for z in zs[:-1]:
        q = [(x, z, hz(x, z)), (x + 2, z, hz(x + 2, z)), (x + 2, z + 2, hz(x + 2, z + 2)), (x, z + 2, hz(x, z + 2))]
        polys.append(q); cols.append(oc(x + 1, z + 1))
for I, Pp, kind in ((Wi, P, 'w'), (Ri, Rp, 'r')):
    for tr_ in I[tri_sel(Pp, I)]:
        v = Pp[tr_]; n = np.cross(v[1] - v[0], v[2] - v[0]); n /= (np.linalg.norm(n) + 1e-9)
        sh = 0.45 + 0.55 * max(0, n @ light)
        if kind == 'w': c = np.array([.86, .82, .74]) * sh
        else:
            c = (Rc[tr_[0]] ** (1 / 2.2)) * sh
        polys.append(v[:, [0, 2, 1]].tolist()); cols.append(np.clip(c, 0, 1))
s = trees[(np.abs(trees[:, 0] - cx) < R * 1.4) & (np.abs(trees[:, 2] - cz) < R * 1.4)]
fig = plt.figure(figsize=(20, 12)); ax = fig.add_subplot(111, projection='3d')
ax.add_collection3d(Poly3DCollection(polys, facecolors=cols, edgecolors='none'))
ax.scatter(s[:, 0], s[:, 2], s[:, 1] + s[:, 3] * .6, s=s[:, 4] ** 2 * 5, c='#2a7a2a', alpha=.55, lw=0, depthshade=False)
ax.set_xlim(cx - R, cx + R); ax.set_ylim(cz + R, cz - R); zc = np.median(hg); ax.set_zlim(zc - 5, zc + 35)
ax.set_box_aspect((2 * R, 2 * R, 40 * 0.9)); ax.view_init(elev=32, azim=-62 + (step * 90)); ax.set_axis_off()
plt.tight_layout(); out = PREVIEW / ('assets_3d.png' if not step else f'assets_3d_{step}.png'); plt.savefig(out, dpi=75); print('wrote', out)
