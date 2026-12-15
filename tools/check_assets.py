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
trees = np.fromfile(A / 'trees.bin', '<f4').reshape(-1, 5)
t = meta['terrain']; hg = np.fromfile(A / t['heights'], '<f4').reshape(t['rows'], t['cols'])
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
print('accessor names sample:', [a['name'] for a in js['accessors']][:6])
print('buildings with walls', len(np.unique(g['walls']['attrs']['_BUILDING'])), 'with roofs', len(np.unique(g['roofs']['attrs']['_BUILDING'])), 'of', len(bi))
# ---- top-down
ortho = plt.imread(A / t['texture'])
x1 = t['x0'] + (t['cols'] - 1) * t['cell']; z1 = t['z0'] + (t['rows'] - 1) * t['cell']
def topdown(ax, xl, zl, tree_step):
    ax.imshow(ortho, extent=(t['x0'], x1, z1, t['z0']), interpolation='bilinear')
    for r in roads:
        p = np.array(r['pts']); ax.plot(p[:, 0], p[:, 2], color='#ffd400', lw=max(r['width'] / 4, .6), alpha=.8)
    col = {'lod2': '#ff3030', 'osm_lidar': '#20e0ff', 'lidar': '#ff00ff', 'construction': '#ffffff'}
    for b in bi: ax.add_patch(MPoly(np.array(b['footprint']), closed=True, fill=False, ec=col[b['source']], lw=1.0))
    s = trees[::tree_step]; ax.scatter(s[:, 0], s[:, 2], s=s[:, 4] ** 2 * .6, c='#00ff40', alpha=.5, lw=0)
    ax.set_xlim(*xl); ax.set_ylim(zl[1], zl[0]); ax.set_aspect('equal')
fig, axs = plt.subplots(1, 2, figsize=(26, 12), gridspec_kw=dict(width_ratios=[1366, 500]))
topdown(axs[0], (t['x0'], x1), (t['z0'], z1), 4); topdown(axs[1], (-180, 120), (-120, 180), 1)
axs[0].set_title('whole terrain: orto + roads (yellow) + footprints (red LoD2, cyan osm_lidar, magenta lidar, white construction) + 1/4 trees')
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
