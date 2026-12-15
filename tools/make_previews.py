"""Preview sheets for the v2 pipeline steps (read data/raw + public/assets, write data/preview/):
  deshadow.png   before (raw orto) / after (shipped tiles) crops: village street, farmyard, forest edge, ...
  tree_kinds.png orto crops with the trees overlaid (green = deciduous, blue = conifer, circle = crown radius)
Run: uv run python tools/make_previews.py [deshadow|trees]"""
import json, sys
from pathlib import Path
import numpy as np, rasterio
from rasterio.windows import Window
from PIL import Image, ImageDraw
sys.path.insert(0, str(Path(__file__).parent))
from common import ROOT, RAW, PREVIEW
A = ROOT / 'public/assets'
meta = json.load(open(A / 'meta.json')); t = meta['terrain']; E0, N0 = meta['origin']['E0'], meta['origin']['N0']
x0, z0 = t['x0'], t['z0']
tiles = [np.asarray(Image.open(A / f)) for f in t['textures']['high']['files']]
full = np.vstack([np.hstack(tiles[:2]), np.hstack(tiles[2:])])        # 0.25 m/px, NW corner (x0, z0)
PX = 4.0
def crop_after(x, z, half):
    c = int((x - x0) * PX); r = int((z - z0) * PX); h = int(half * PX); return full[max(r - h, 0):r + h, max(c - h, 0):c + h]
_o = rasterio.open(RAW / 'orto_2024_rgb.tif')
def crop_before(x, z, half):
    c = int((x - x0) * PX); r = int((z - z0) * PX); h = int(half * PX)
    # raw orto window with the same pixel grid as the tiles
    E_nw = E0 + x0; N_nw = N0 - z0                                      # NW corner of the extent (E, N)
    ox, oy = int(round((E_nw - _o.transform.c) / 0.25)), int(round((_o.transform.f - N_nw) / 0.25))
    return np.moveaxis(_o.read(window=Window(ox + max(c - h, 0), oy + max(r - h, 0), 2 * h, 2 * h))[:3], 0, -1)

def sheet(rows, out, scale=1):
    W = max(i.width for i in rows); S = Image.new('RGB', (W, sum(i.height for i in rows) + 4 * len(rows)), (255, 255, 255)); y = 0
    for i in rows: S.paste(i, (0, y)); y += i.height + 4
    S.save(out); print('wrote', out, S.size)

def deshadow(spots, half=40):
    rows = []
    for lab, (x, z) in spots.items():
        a, b = crop_before(x, z, half), crop_after(x, z, half)
        im = Image.fromarray(np.hstack([a, np.full((a.shape[0], 6, 3), 255, 'u1'), b])); d = ImageDraw.Draw(im)
        d.text((6, 6), f'{lab}  x={x} z={z}   before | after', fill=(255, 255, 0)); rows.append(im)
    sheet(rows, PREVIEW / 'deshadow.png')

def trees(spots, half=30):
    tr = np.fromfile(A / 'trees.bin', '<f4').reshape(-1, meta['trees']['stride']); rows = []
    for lab, (x, z) in spots.items():
        a = Image.fromarray(crop_after(x, z, half)).resize((int(2 * half * PX * 1.5),) * 2, Image.LANCZOS); sc = 1.5 * PX
        pl = Image.fromarray(crop_after(x, z, half)).resize(a.size, Image.LANCZOS); d = ImageDraw.Draw(a)
        m = (abs(tr[:, 0] - x) < half) & (abs(tr[:, 2] - z) < half)
        for tx, tz, th, trr, k in tr[m][:, [0, 2, 3, 4, 5]]:
            cx, cy = (tx - (x - half)) * sc, (tz - (z - half)) * sc; col = (0, 120, 255) if k == 1 else (60, 255, 60)
            d.ellipse([cx - trr * sc, cy - trr * sc, cx + trr * sc, cy + trr * sc], outline=col, width=1); d.ellipse([cx - 2, cy - 2, cx + 2, cy + 2], fill=col)
        d.text((6, 6), f'{lab} x={x} z={z}: {int(((tr[m][:, 5]) == 1).sum())} conifer (blue) / {int(((tr[m][:, 5]) == 0).sum())} deciduous (green)', fill=(255, 255, 0))
        rows.append(Image.fromarray(np.hstack([np.asarray(pl), np.full((pl.height, 6, 3), 255, 'u1'), np.asarray(a)])))
    sheet(rows, PREVIEW / 'tree_kinds.png')

if __name__ == '__main__':
    what = sys.argv[1:] or ['deshadow', 'trees']
    if 'deshadow' in what: deshadow({'village street': (-20, 20), 'street / garden shadows': (9, -129), 'farmyard': (-471, 31), 'forest edge': (-631, -369)})
    if 'trees' in what: trees(json.loads(sys.argv[2]) if len(sys.argv) > 2 else {'forest interior': (-631, -369), 'forest 2': (249, -49), 'village trees': (-20, -100), 'farm trees': (-471, 31)})
