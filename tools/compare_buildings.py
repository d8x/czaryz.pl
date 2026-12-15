"""Task 3: compare LoD2 vs OSM buildings inside the village bbox, using nDSM (lidar 2023) and orto (2024).
Outputs: data/work/buildings_compare.json, buildings_compare.md, data/preview/crops/*.png
"""
import json, sys, collections, math
import numpy as np, rasterio
from rasterio import features
from rasterio.windows import Window
from scipy import ndimage as ndi
from shapely.geometry import box, Polygon
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely import affinity
from PIL import Image, ImageDraw, ImageFont
import matplotlib; matplotlib.use('Agg'); from matplotlib import cm
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
import common

SMALL_M2 = 20.0          # "shed" threshold
MIN_H_MED, MIN_H_P90 = 2.0, 2.5   # footprint counts as "has a building" in nDSM
CAND_H, CAND_AREA = 2.5, 25.0
ERODE = 0.5
bb = json.load(open(common.WORK / 'bbox.json'))['bbox_2180']
BB = box(bb['minx'], bb['miny'], bb['maxx'], bb['maxy'])

# ---------- rasters
with rasterio.open(common.RAW / 'nmt_2023.asc') as r: nmt = r.read(1).astype('f4'); T = r.transform; nd = r.nodata
with rasterio.open(common.RAW / 'nmpt_2023.asc') as r: nmpt = r.read(1).astype('f4'); assert r.transform == T
bad = (nmt == nd) | (nmpt == nd)
ndsm = np.where(bad, np.nan, np.clip(nmpt - nmt, 0, None)).astype('f4')
H, W = ndsm.shape
orto = rasterio.open(common.RAW / 'orto_2024_rgb.tif')

def mask_of(g, shape=ndsm.shape, transform=T):
    return features.rasterize([(g, 1)], out_shape=shape, transform=transform, fill=0, dtype='uint8').astype(bool)

def stats(g):
    gg = g.buffer(-ERODE)
    if gg.is_empty or gg.area < 3: gg = g
    minx, miny, maxx, maxy = gg.bounds
    c0, r0 = ~T * (minx - 1, maxy + 1); c1, r1 = ~T * (maxx + 1, miny - 1)
    c0, r0, c1, r1 = max(int(c0), 0), max(int(r0), 0), min(int(c1) + 1, W), min(int(r1) + 1, H)
    if c1 <= c0 or r1 <= r0: return None
    sub = ndsm[r0:r1, c0:c1]; tr = T * T.translation(c0, r0)
    m = mask_of(gg, sub.shape, tr)
    v = sub[m]; v = v[~np.isnan(v)]
    if v.size == 0:  # tiny footprint: sample at centroid pixel
        c, r = ~T * (g.centroid.x, g.centroid.y); v = ndsm[[min(max(int(r), 0), H-1)], [min(max(int(c), 0), W-1)]]
    return dict(ndsm_median=round(float(np.median(v)), 2), ndsm_p90=round(float(np.percentile(v, 90)), 2), n_px=int(v.size))

# ---------- buildings
lod = [b for b in common.load_lod2() if BB.contains(b['geom'].centroid)]
osm = [b for b in common.osm_buildings() if BB.contains(b['geom'].centroid)]
print('LoD2', len(lod), 'OSM', len(osm))
ot = STRtree([b['geom'] for b in osm])
pairs = []
for i, lb in enumerate(lod):
    for j in ot.query(lb['geom'], predicate='intersects'):
        a, b = lb['geom'], osm[j]['geom']
        inter = a.intersection(b).area
        if inter <= 0: continue
        iou = inter / (a.area + b.area - inter); fs = inter / min(a.area, b.area)
        if iou >= 0.3 or fs >= 0.3: pairs.append((i, int(j), round(iou, 3), round(fs, 3)))
lod_m = collections.defaultdict(list); osm_m = collections.defaultdict(list)
for i, j, iou, fs in pairs: lod_m[i].append(j); osm_m[j].append(i)

recs = []
def rec(src, idx, b):
    g = b['geom']; s = stats(g) or dict(ndsm_median=None, ndsm_p90=None, n_px=0)
    d = dict(source=src, id=str(b['id']), area_m2=round(g.area, 1), centroid_2180=[round(g.centroid.x, 1), round(g.centroid.y, 1)],
             small=bool(g.area < SMALL_M2), **s)
    return d
for i, b in enumerate(lod):
    d = rec('lod2', i, b); d['matched_osm_ids'] = [str(osm[j]['id']) for j in lod_m.get(i, [])]
    d.update(aktZrodla=b['attrs'].get('aktZrodla'), zrodloDach=b['attrs'].get('zrodloDach'), wersjaId=b['attrs'].get('wersjaId'),
             footprint_src=b['footprint_src'], lod2_height_m=round(b['zmax'] - b['zmin'], 2) if b['zmax'] is not None else None,
             roofType=b['roofType'], sheet=b['sheet'])
    d['_g'] = b['geom']; recs.append(d)
for j, b in enumerate(osm):
    d = rec('osm', j, b); d['matched_lod2_ids'] = [lod[i]['id'] for i in osm_m.get(j, [])]
    t = b['tags']; d.update(osm_building=t.get('building'), osm_tags={k: v for k, v in t.items() if k != 'building'})
    d['_g'] = b['geom']; recs.append(d)

def has_bldg(d):
    return d['ndsm_median'] is not None and (d['ndsm_median'] >= MIN_H_MED or d['ndsm_p90'] >= MIN_H_P90)
for d in recs:
    if d['source'] == 'lod2':
        if d['matched_osm_ids']: d['class'] = 'both'
        elif has_bldg(d): d['class'] = 'lod2_only_unmapped_in_osm'
        elif d['ndsm_p90'] is not None and d['ndsm_p90'] < 1.5: d['class'] = 'lod2_only_probably_demolished'
        else: d['class'] = 'lod2_only_doubtful'
    else:
        if d['matched_lod2_ids']: d['class'] = 'both'
        elif has_bldg(d): d['class'] = 'osm_only_confirmed'
        else: d['class'] = 'osm_only_doubtful'

# ---------- candidates (in neither dataset)
allfp = unary_union([d['_g'] for d in recs]).buffer(2.0)
fpm = mask_of(allfp)
hi = np.nan_to_num(ndsm, nan=0) >= CAND_H
hi &= ~fpm
hi = ndi.binary_opening(hi, structure=np.ones((3, 3)))
lab, n = ndi.label(hi, structure=np.ones((3, 3)))
# window of bbox
c0, r0 = ~T * (bb['minx'], bb['maxy']); c1, r1 = ~T * (bb['maxx'], bb['miny'])
inb = np.zeros_like(hi); inb[int(r0):int(r1), int(c0):int(c1)] = True
sl = ndi.find_objects(lab)
lap = np.abs(nmpt - ndi.uniform_filter(nmpt, 3))
cands = []
for k, s in enumerate(sl, 1):
    m = lab[s] == k; area = int(m.sum())
    if area < CAND_AREA: continue
    rows, cols = np.where(m); rows += s[0].start; cols += s[1].start
    if not inb[rows, cols].mean() > 0.5: continue
    v = ndsm[rows, cols]
    me = ndi.binary_erosion(m, border_value=0); 
    rr, cc = np.where(me); rr += s[0].start; cc += s[1].start
    rough = float(np.mean(lap[rr, cc])) if len(rr) else float(np.mean(lap[rows, cols]))
    # polygon from mask
    shp = [Polygon(sh['coordinates'][0]) for sh, val in features.shapes(m.astype('uint8'), mask=m, transform=T * T.translation(s[1].start, s[0].start))]
    poly = unary_union(shp)
    hull = poly.convex_hull; mrr = poly.minimum_rotated_rectangle
    # greenness from orto
    mnx, mny, mxx, mxy = poly.bounds
    w = rasterio.windows.from_bounds(mnx, mny, mxx, mxy, orto.transform).round_offsets().round_lengths()
    img = orto.read(window=w, boundless=True, fill_value=0).astype('f4')
    om = features.rasterize([(poly, 1)], out_shape=img.shape[1:], transform=orto.window_transform(w), fill=0, dtype='uint8').astype(bool)
    if om.sum() > 0:
        R, G_, B_ = (img[q][om] for q in range(3)); exg = float(np.median(2 * G_ - R - B_)); gfrac = float(np.mean((G_ > R + 3) & (G_ > B_ + 3)))
    else: exg, gfrac = float('nan'), float('nan')
    cands.append(dict(source='candidate', id=f'cand{len(cands)+1}', area_m2=round(poly.area, 1), centroid_2180=[round(poly.centroid.x, 1), round(poly.centroid.y, 1)],
                      ndsm_median=round(float(np.nanmedian(v)), 2), ndsm_p90=round(float(np.nanpercentile(v, 90)), 2), ndsm_max=round(float(np.nanmax(v)), 2),
                      ndsm_std=round(float(np.nanstd(v)), 2), roughness_nmpt=round(rough, 3), solidity=round(poly.area / hull.area, 2), rect_fill=round(poly.area / mrr.area, 2),
                      orto_exg_median=round(exg, 1), orto_green_frac=round(gfrac, 2), _g=poly))
print('raw candidate regions >=25 m2:', len(cands))
# candidate = smooth (low NMPT roughness), not green, compact, low height variance
for d in cands:
    ok = (d['roughness_nmpt'] <= 0.32 and d['orto_green_frac'] <= 0.4 and d['solidity'] >= 0.75
          and d['rect_fill'] >= 0.6 and d['ndsm_std'] <= 1.8 and d['ndsm_median'] <= 9)
    d['class'] = 'candidate_building' if ok else 'candidate_rejected_tree'
    d['confidence'] = 'high' if (ok and d['roughness_nmpt'] <= 0.2 and d['ndsm_std'] <= 0.8 and d['orto_green_frac'] <= 0.15) else ('low' if ok else None)
fp_union = unary_union([d['_g'] for d in recs])
for d in cands:
    d['dist_to_nearest_footprint_m'] = round(float(d['_g'].distance(fp_union)), 1)
    d['adjacent_to_existing'] = bool(d['dist_to_nearest_footprint_m'] <= 4.0)
recs += cands
print(collections.Counter(d['class'] for d in cands))

# ---------- crops
CR = common.PREVIEW / 'crops'
for f in CR.glob('*.png'): f.unlink()
cmap = matplotlib.colormaps['turbo']
def crop(d, tag):
    cx, cy = d['centroid_2180']; half = 20.0
    w = rasterio.windows.from_bounds(cx - half, cy - half, cx + half, cy + half, orto.transform).round_offsets().round_lengths()
    img = orto.read(window=w, boundless=True, fill_value=0)
    im = Image.fromarray(np.moveaxis(img, 0, -1).astype('uint8')).resize((480, 480), Image.LANCZOS)
    sc = 480 / (2 * half)
    def px(g, im_x0=0):
        out = []
        for polys in (g.geoms if hasattr(g, 'geoms') else [g]):
            out.append([((x - (cx - half)) * sc + im_x0, ((cy + half) - y) * sc) for x, y in polys.exterior.coords])
        return out
    # nDSM panel
    sub = ndsm[max(int((~T * (cx - half, cy + half))[1]), 0):, :]
    c0_, r0_ = ~T * (cx - half, cy + half); c0_, r0_ = int(round(c0_)), int(round(r0_))
    nd = np.full((40, 40), np.nan, 'f4'); src = ndsm[max(r0_, 0):r0_ + 40, max(c0_, 0):c0_ + 40]; nd[:src.shape[0], :src.shape[1]] = src
    rgb = (cmap(np.clip(np.nan_to_num(nd) / 10, 0, 1))[..., :3] * 255).astype('uint8')
    pm = Image.fromarray(rgb).resize((480, 480), Image.NEAREST)
    canvas = Image.new('RGB', (960, 480)); canvas.paste(im, (0, 0)); canvas.paste(pm, (480, 0))
    dr = ImageDraw.Draw(canvas)
    for x0 in (0, 480):
        for other in recs:
            if other['source'] == 'candidate' or not other['_g'].intersects(box(cx - half, cy - half, cx + half, cy + half)): continue
            col = (255, 255, 0) if other['source'] == 'lod2' else (0, 255, 255)
            for ring in px(other['_g'], x0): dr.line(ring, fill=col, width=2 if other is d else 1)
    if d['source'] == 'candidate':
        for x0 in (0, 480):
            for ring in px(d['_g'], x0): dr.line(ring, fill=(255, 0, 255), width=2)
    dr.text((4, 4), f"{d['id']} {d['class']} {d['area_m2']}m2 med={d.get('ndsm_median')} p90={d.get('ndsm_p90')}", fill=(255, 255, 255))
    dr.text((484, 4), 'nDSM 0-10 m (turbo); yellow=LoD2 cyan=OSM magenta=cand', fill=(255, 255, 255))
    fn = f"{tag}_{d['source']}_{d['id']}.png"; canvas.save(CR / fn); d['crop'] = f'data/preview/crops/{fn}'
rej = [d for d in recs if d['class'] == 'candidate_rejected_tree' and d['area_m2'] < 400]
rej_sample = set(id(d) for d in rej[::max(1, len(rej) // 12)])
for d in recs:
    if d['class'] == 'candidate_rejected_tree' and id(d) not in rej_sample: continue
    if d['class'] in ('osm_only_confirmed', 'osm_only_doubtful', 'lod2_only_unmapped_in_osm', 'lod2_only_probably_demolished', 'lod2_only_doubtful', 'candidate_building', 'candidate_rejected_tree'):
        crop(d, d['class'])

# ---------- output
for d in recs: d['centroid_wgs84'] = [round(v, 6) for v in common.T_INV.transform(*d['centroid_2180'])]
def clean(d): return {k: v for k, v in d.items() if k != '_g'}
json.dump([clean(d) for d in recs], open(common.WORK / 'buildings_compare.json', 'w'), indent=1, ensure_ascii=False)
# save footprints for preview
import pickle
pickle.dump([dict(source=d['source'], id=d['id'], cls=d['class'], geom=d['_g'], small=d.get('small', False)) for d in recs], open(common.WORK / 'buildings_compare_geoms.pkl', 'wb'))
C = collections.Counter((d['source'], d['class'], d.get('small', False)) for d in recs)
for k, v in sorted(C.items()): print(k, v)
json.dump(dict(pairs=pairs), open(common.WORK / 'buildings_pairs.json', 'w'))
print('pairs', len(pairs))

# ---------- markdown summary
def n(src, cls, small=None): return sum(1 for d in recs if d['source'] == src and d['class'] == cls and (small is None or d.get('small') == small))
lodY = collections.Counter(d['aktZrodla'] for d in recs if d['source'] == 'lod2')
cb = [d for d in recs if d['class'] == 'candidate_building']
md = f"""# Buildings comparison, bbox {bb}

LoD2 footprints (centroid in bbox): {len(lod)}; OSM building ways: {len(osm)}; overlap pairs (IoU>=0.3 or intersection>=30% of smaller): {len(pairs)}.
nDSM = NMPT - NMT (lidar 2023-05-11), footprint eroded {ERODE} m. "has building" = median >= {MIN_H_MED} m or p90 >= {MIN_H_P90} m.

| class | LoD2 | OSM |
|---|---|---|
| (a) both | {n('lod2','both')} | {n('osm','both')} |
| (b) OSM only, confirmed by nDSM | - | {n('osm','osm_only_confirmed')} (of which <{SMALL_M2:.0f} m2: {n('osm','osm_only_confirmed',True)}) |
| (b) OSM only, doubtful (no height) | - | {n('osm','osm_only_doubtful')} (of which <{SMALL_M2:.0f} m2: {n('osm','osm_only_doubtful',True)}) |
| (c) LoD2 only, exists (not in OSM) | {n('lod2','lod2_only_unmapped_in_osm')} | - |
| (c) LoD2 only, probably demolished (p90<1.5 m) | {n('lod2','lod2_only_probably_demolished')} | - |
| (c) LoD2 only, doubtful (p90 1.5-2.5 m) | {n('lod2','lod2_only_doubtful')} | - |
| small (<{SMALL_M2:.0f} m2) overall | {sum(1 for d in recs if d['source']=='lod2' and d['small'])} | {sum(1 for d in recs if d['source']=='osm' and d['small'])} |

(d) nDSM candidates in neither dataset (>= {CAND_H} m, >= {CAND_AREA:.0f} m2, smooth, not green, compact; outside footprints+2 m): **{len(cb)}**
(standalone >4 m from any footprint: {sum(1 for d in cb if not d['adjacent_to_existing'])}; adjacent annex-like: {sum(1 for d in cb if d['adjacent_to_existing'])}).
High-confidence candidates (roughness<=0.2, nDSM std<=0.8, green<=0.15): {sum(1 for d in cb if d['confidence']=='high')} (standalone: {sum(1 for d in cb if d['confidence']=='high' and not d['adjacent_to_existing'])}). Visual check of the 17 standalone ones: ~3 real structures (one clear 108 m2 house, one white shed, one gazebo), the rest tree/shrub-like - treat candidates as leads, not facts.\nRaw >=2.5 m regions: {len(cands)}, rejected as tree-like: {len(cands)-len(cb)}.

LoD2 aktZrodla (source year) in bbox: {dict(sorted(lodY.items()))}
LoD2 zrodloDach: {dict(collections.Counter(d['zrodloDach'] for d in recs if d['source']=='lod2'))}
Crops (orto 2024 left, nDSM right; yellow=LoD2, cyan=OSM, magenta=candidate): data/preview/crops/ (rejected-tree candidates only sampled).
"""
open(common.WORK / 'buildings_compare.md', 'w').write(md); print(md)
