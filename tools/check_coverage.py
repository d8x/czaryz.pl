"""Task 2: do NMT/NMPT/orto/LoD2 cover data/work/bbox.json? Writes data/work/coverage.json"""
import json, sys, collections
import numpy as np, rasterio
from rasterio.windows import from_bounds
from shapely.geometry import box
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
import common
bb = json.load(open(common.WORK / 'bbox.json'))['bbox_2180']
B = (bb['minx'], bb['miny'], bb['maxx'], bb['maxy']); res = {}
for name, f in (('nmt', 'nmt_2023.asc'), ('nmpt', 'nmpt_2023.asc'), ('orto', 'orto_2024_rgb.tif')):
    with rasterio.open(common.RAW / f) as r:
        rb = r.bounds; inside = rb.left <= B[0] and rb.bottom <= B[1] and rb.right >= B[2] and rb.top >= B[3]
        w = from_bounds(*B, transform=r.transform); a = r.read(1, window=w.round_offsets().round_lengths())
        nd = r.nodata
        bad = (a == nd) if nd is not None else np.zeros(a.shape, bool)
        if name == 'orto': bad = np.all(r.read(window=w.round_offsets().round_lengths()) == 0, axis=0)
        res[name] = dict(file=f, crs=str(r.crs), bounds=list(rb), res=r.res, nodata=nd, bbox_inside_raster=bool(inside),
                         nodata_pixels_in_bbox=int(bad.sum()), pixels_in_bbox=int(a.size), nodata_frac=float(bad.mean()),
                         margin_m=dict(W=B[0]-rb.left, S=B[1]-rb.bottom, E=rb.right-B[2], N=rb.top-B[3]))
L = [x for x in common.load_lod2() if x['geom'].intersects(box(*B))]
res['lod2'] = dict(buildings_intersecting_bbox=len(L), by_sheet=dict(collections.Counter(x['sheet'] for x in L)))
res['needed_downloads'] = [] if all(res[k]['bbox_inside_raster'] and res[k]['nodata_frac'] < 0.001 for k in ('nmt', 'nmpt', 'orto')) and set(res['lod2']['by_sheet']) == {'M-34-40-D-d-1-3'} else 'SEE DETAILS'
json.dump(res, open(common.WORK / 'coverage.json', 'w'), indent=1)
print(json.dumps(res, indent=1))
