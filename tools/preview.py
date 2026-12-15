"""Task 5: data/preview/overview.png (whole bbox) and center.png (600x600 m, 0.5 m/px)."""
import json, sys, pickle
import numpy as np, rasterio
from rasterio.enums import Resampling
from rasterio.windows import from_bounds
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
import common
bj = json.load(open(common.WORK / 'bbox.json')); bb = bj['bbox_2180']
G = pickle.load(open(common.WORK / 'buildings_compare_geoms.pkl', 'rb'))
roads = common.osm_lines()
CLS = {'both': (40, 200, 60), 'osm_only_confirmed': (255, 140, 0), 'osm_only_doubtful': (255, 220, 0),
       'lod2_only_unmapped_in_osm': (0, 150, 255), 'lod2_only_probably_demolished': (230, 20, 20), 'lod2_only_doubtful': (255, 100, 100),
       'candidate_building': (255, 0, 255)}
ROAD = {'tertiary': (255, 255, 255), 'residential': (200, 200, 255), 'unclassified': (180, 180, 255), 'service': (150, 255, 255), 'track': (255, 190, 120)}
try: FONT = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 16)
except Exception: FONT = ImageFont.load_default()

def render(x0, y0, x1, y1, mpp, out, frame=True):
    wpx, hpx = int(round((x1 - x0) / mpp)), int(round((y1 - y0) / mpp))
    with rasterio.open(common.RAW / 'orto_2024_rgb.tif') as o:
        w = from_bounds(x0, y0, x1, y1, o.transform)
        img = o.read(window=w, out_shape=(3, hpx, wpx), resampling=Resampling.average, boundless=True, fill_value=0)
    im = Image.fromarray(np.moveaxis(img, 0, -1).astype('uint8')).convert('RGBA')
    ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
    P = lambda xy: [((x - x0) / mpp, (y1 - y) / mpp) for x, y in xy]
    for r in roads:
        c = ROAD.get(r['tags']['highway'], (255, 255, 0))
        d.line(P(r['geom'].coords), fill=c + (230,), width=max(2, int(3 / mpp / 2)))
    def polys(g): return list(g.geoms) if hasattr(g, 'geoms') else [g]
    for g in G:   # fills for OSM/candidates by class, LoD2 outline in yellow
        if g['source'] == 'lod2': continue
        for p in polys(g['geom']):
            col = CLS.get(g['cls']);
            if col is None: continue
            d.polygon(P(p.exterior.coords), fill=col + (70,), outline=col + (255,))
    for g in G:
        if g['source'] != 'lod2': continue
        col = CLS.get(g['cls'], (255, 255, 0))
        for p in polys(g['geom']): d.line(P(p.exterior.coords), fill=(255, 255, 0, 255), width=1)
        if g['cls'] != 'both':
            for p in polys(g['geom']): d.line(P(p.exterior.coords), fill=col + (255,), width=2)
    if frame:
        d.rectangle([P([(bb['minx'], bb['maxy'])])[0], P([(bb['maxx'], bb['miny'])])[0]], outline=(255, 255, 255, 255), width=3)
    im = Image.alpha_composite(im, ov); dr = ImageDraw.Draw(im)
    # legend
    items = [('both LoD2+OSM (green fill)', CLS['both']), ('OSM only, nDSM-confirmed', CLS['osm_only_confirmed']), ('OSM only, doubtful', CLS['osm_only_doubtful']),
             ('LoD2 only, exists (blue)', CLS['lod2_only_unmapped_in_osm']), ('LoD2 only, probably demolished (red; none)', CLS['lod2_only_probably_demolished']),
             ('nDSM candidate (neither)', CLS['candidate_building']), ('LoD2 outline (yellow, thin)', (255, 255, 0))] + [(f'highway={k}', v) for k, v in ROAD.items() if k != 'unclassified']
    lh = 22; bx = 10; by = 10; dr.rectangle([bx, by, bx + 330, by + lh * len(items) + 30], fill=(0, 0, 0, 170))
    dr.text((bx + 8, by + 4), 'Czaryz, orto 2024 + overlays', fill=(255, 255, 255), font=FONT)
    for i, (t, c) in enumerate(items):
        yy = by + 28 + i * lh; dr.rectangle([bx + 8, yy + 3, bx + 28, yy + 15], fill=c, outline=(0, 0, 0)); dr.text((bx + 36, yy), t, fill=(255, 255, 255), font=FONT)
    # scale bar
    L = 100 if (x1 - x0) > 800 else 50; px = L / mpp; sx, sy = 20, im.size[1] - 40
    dr.rectangle([sx - 6, sy - 24, sx + px + 70, sy + 14], fill=(0, 0, 0, 170)); dr.rectangle([sx, sy, sx + px, sy + 6], fill=(255, 255, 255)); dr.text((sx, sy - 22), f'{L} m   (N up, EPSG:2180)', fill=(255, 255, 255), font=FONT)
    im.convert('RGB').save(out); print(out, im.size, f'{mpp} m/px')
if __name__ == '__main__':
    render(bb['minx'], bb['miny'], bb['maxx'], bb['maxy'], (bb['maxx'] - bb['minx']) / 2500, common.PREVIEW / 'overview.png')
    cx, cy = bj['built_up_centroid_2180']
    render(cx - 300, cy - 300, cx + 300, cy + 300, 0.5, common.PREVIEW / 'center.png', frame=False)
