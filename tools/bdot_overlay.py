"""data/preview/bdot_overlay.png: orto around the village centre; buildings by BDOT function, roads by surface, spawn arrow, remiza."""
import json, math
from pathlib import Path
import numpy as np
from PIL import Image
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Polygon as MP
ROOT = Path(__file__).resolve().parent.parent; A = ROOT / 'public/assets'
meta = json.load(open(A / 'meta.json')); B = json.load(open(A / 'buildings.json')); R = json.load(open(A / 'roads.json')); O = json.load(open(A / 'objects.json'))
t = meta['terrain']; im = Image.open(A / 'terrain_ortho.jpg'); W = (t['cols'] - 1) * t['cell']; H = (t['rows'] - 1) * t['cell']
X0, X1, Z0, Z1 = -130, 200, -110, 130
box = (int((X0 - t['x0']) / W * im.size[0]), int((Z0 - t['z0']) / H * im.size[1]), int((X1 - t['x0']) / W * im.size[0]), int((Z1 - t['z0']) / H * im.size[1]))
fig, ax = plt.subplots(figsize=(16, 16 * (Z1 - Z0) / (X1 - X0)), dpi=110)
ax.imshow(im.crop(box), extent=(X0, X1, Z1, Z0))
FC = {'house': '#ffd400', 'farm': '#00e5ff', 'fire_station': '#ff0000', 'holiday_house': '#ff9800', 'shop': '#e040fb', 'greenhouse': '#76ff03', None: '#ffffff'}
SC = {'asphalt': '#ff2d95', 'dirt': '#ff9d00', 'gravel': '#00ff88', None: '#bbbbbb'}
for b in B:
    f = b.get('func'); ax.add_patch(MP(b['footprint'], closed=True, fc=FC[f] + ('99' if f != 'fire_station' else 'cc'), ec=FC[f], lw=2.5 if f == 'fire_station' else 1))
for r in R:
    p = np.array([[q[0], q[2]] for q in r['pts']]); ax.plot(p[:, 0], p[:, 1], color=SC[r.get('surface')], lw=2.2)
sp = meta['spawn']; fw = (-math.sin(sp['yaw']), -math.cos(sp['yaw']))
ax.annotate('', xy=(sp['x'] + fw[0] * 12, sp['z'] + fw[1] * 12), xytext=(sp['x'], sp['z']), arrowprops=dict(arrowstyle='-|>', color='white', lw=3, mutation_scale=25))
ax.plot(sp['x'], sp['z'], 'o', mfc='white', mec='black', ms=9)
for l in meta['landmarks']:
    ax.plot(l['x'], l['z'], '*', color='red', mec='white', ms=22); ax.text(l['x'] + 4, l['z'] + 9, l['name'], color='white', fontsize=12, weight='bold', bbox=dict(fc='black', alpha=.6, pad=2))
for s in O['shrines']: ax.plot(s['x'], s['z'], '^', color='cyan', mec='black', ms=9)
for s in O['busStops']: ax.plot(s['x'], s['z'], 's', color='blue', mec='white', ms=8)
for s in O['transformers']: ax.plot(s['x'], s['z'], 'D', color='yellow', mec='black', ms=7)
ax.set_xlim(X0, X1); ax.set_ylim(Z1, Z0); ax.set_axis_off()
from matplotlib.lines import Line2D
lg = [Line2D([], [], color=c, lw=6, label=f'bldg {k}') for k, c in FC.items() if k] + [Line2D([], [], color='#ffffff', lw=6, label='bldg no BDOT match')] + [Line2D([], [], color=c, lw=3, label=f'road {k}') for k, c in SC.items()]
ax.legend(handles=lg, loc='lower right', fontsize=9, framealpha=.8)
fig.savefig(ROOT / 'data/preview/bdot_overlay.png', bbox_inches='tight', pad_inches=0.02); print('ok')
