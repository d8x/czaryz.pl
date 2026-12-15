"""roof colour check sheet -> data/preview/roof_colors.png (+ histogram vs previous run if given)"""
import json, sys, random
import numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from common import ROOT, PREVIEW
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import Polygon as MP, Rectangle
A = ROOT / 'public/assets'; bi = json.load(open(A / 'buildings.json')); meta = json.load(open(A / 'meta.json')); t = meta['terrain']
im = plt.imread(A / t['texture']); W = (t['cols'] - 1) * t['cell']; Hh = (t['rows'] - 1) * t['cell']
random.seed(3); pick = random.sample([b for b in bi if b['source'] != 'construction'], 11) + [b for b in bi if b['source'] == 'construction']
fig, axs = plt.subplots(3, 4, figsize=(16, 12))
for ax, b in zip(axs.ravel(), pick):
    fp = np.array(b['footprint']); c = fp.mean(0); h = 18
    c0 = int((c[0] - h - t['x0']) / W * im.shape[1]); c1 = int((c[0] + h - t['x0']) / W * im.shape[1])
    r0 = int((c[1] - h - t['z0']) / Hh * im.shape[0]); r1 = int((c[1] + h - t['z0']) / Hh * im.shape[0])
    ax.imshow(im[max(r0, 0):r1, max(c0, 0):c1], extent=(c[0] - h, c[0] + h, c[1] + h, c[1] - h))
    ax.add_patch(MP(fp, closed=True, fill=False, ec='yellow', lw=1.5))
    ax.add_patch(Rectangle((c[0] + h - 9, c[1] - h), 9, 9, fc=np.array(b['roofRGB']) / 255, ec='white'))
    ax.set_title(f"#{b['i']} {b['source']} {b['roofRGB']}", fontsize=9); ax.set_xticks([]); ax.set_yticks([])
plt.tight_layout(); plt.savefig(PREVIEW / 'roof_colors.png', dpi=70)
if len(sys.argv) > 1:
    old = json.load(open(sys.argv[1]))
    def stat(L):
        v = np.array([b['roofRGB'] for b in L if b['source'] != 'construction']); lum = v @ [.299, .587, .114]
        bluish = ((v[:, 2] > v[:, 0] + 15)).sum()
        return dict(median=np.median(v, 0).tolist(), lum_hist=np.histogram(lum, bins=[0, 60, 90, 120, 150, 180, 210, 256])[0].tolist(), dark_lt90=int((lum < 90).sum()), blue_dominant=int(bluish))
    print('before', stat(old)); print('after ', stat(bi))
