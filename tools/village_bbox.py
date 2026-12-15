"""Task 1: built-up extent of Czaryż -> data/work/bbox.json

Rule: take all building footprints (OSM ways + LoD2 GroundSurface, duplicates are harmless),
link any two footprints that are <= GAP m apart (single linkage = chain of buildings),
assign every addr:housenumber point to the cluster of its nearest building, and keep
clusters in which the majority of addresses have addr:place=Czaryż. Bbox = union bounds
+ MARGIN m, rounded outward to whole metres.
"""
import json, collections, sys
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from shapely.strtree import STRtree
from shapely.ops import unary_union
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
import common

GAP, MARGIN = 80.0, 200.0
PLACES = {'Czaryż (OSM place node)': (50.72145, 19.89049), 'Wola Czaryska': (50.70825, 19.86714),
          'Bieganów': (50.71043, 19.90540), 'Pod Lasem': (50.72678, 19.88196), 'Górka': (50.70608, 19.87967)}

els = common.load_osm()
A = common.osm_addr_points(els); O = common.osm_buildings(els)
L = [b for b in common.load_lod2() if 561000 < b['geom'].centroid.x < 564600 and 315300 < b['geom'].centroid.y < 318800]
G = [b['geom'] for b in O] + [b['geom'] for b in L]
src = ['osm'] * len(O) + ['lod2'] * len(L)
tr = STRtree(G)
pr = tr.query(G, predicate='dwithin', distance=GAP)
m = coo_matrix((np.ones(pr.shape[1]), (pr[0], pr[1])), shape=(len(G),) * 2)
k, lab = connected_components(m, directed=False)
addr = collections.defaultdict(collections.Counter)
for a in A: addr[lab[tr.nearest(a['geom'])]][a['tags']['addr:place']] += 1

clusters = {}
for l, c in addr.items():
    idx = np.where(lab == l)[0]; u = unary_union([G[i] for i in idx])
    clusters[int(l)] = dict(addr=dict(c), n_footprints=len(idx), n_osm=sum(src[i] == 'osm' for i in idx),
                            n_lod2=sum(src[i] == 'lod2' for i in idx), bounds=[round(v, 1) for v in u.bounds], geom=u)
keep = [l for l, c in clusters.items() if clusters[l]['addr'].get('Czaryż', 0) > sum(clusters[l]['addr'].values()) / 2]
core = max(keep, key=lambda l: clusters[l]['n_footprints'])
u = unary_union([clusters[l]['geom'] for l in keep]); x0, y0, x1, y1 = u.bounds
uc = clusters[core]['geom'].bounds
def box(b, mg):
    import math
    return [math.floor(b[0] - mg), math.floor(b[1] - mg), math.ceil(b[2] + mg), math.ceil(b[3] + mg)]
bb = box((x0, y0, x1, y1), MARGIN); bb_core = box(uc, MARGIN)
def wgs(b):
    (w, s), (e, n) = common.T_INV.transform(b[0], b[1]), common.T_INV.transform(b[2], b[3])
    cs = [common.T_INV.transform(x, y) for x, y in ((b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3]))]
    return dict(min_lon=min(c[0] for c in cs), min_lat=min(c[1] for c in cs), max_lon=max(c[0] for c in cs), max_lat=max(c[1] for c in cs))
cen = ((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2)
bcen = (u.centroid.x, u.centroid.y)
# gaps between Czaryż core cluster and other address clusters
gaps = {}
for l, c in clusters.items():
    if l in keep: continue
    gaps['/'.join(c['addr'])] = gaps.get('/'.join(c['addr']), []) + [round(clusters[core]['geom'].distance(c['geom']))]
place_xy = {n: [round(v, 1) for v in common.T_FWD.transform(lo, la)] for n, (la, lo) in PLACES.items()}
place_clu = {}
for n, (x, y) in place_xy.items():
    from shapely.geometry import Point
    j = tr.nearest(Point(x, y)); place_clu[n] = dict(nearest_footprint_m=round(G[j].distance(Point(x, y))), cluster_addr=dict(addr.get(int(lab[j]), {})), in_czaryz_cluster=bool(int(lab[j]) in keep))
rel = [dict(id=e['id'], tags=e['tags'], n_members=len(e['members'])) for e in els if e['type'] == 'relation']
out = dict(
    rule=f'single-linkage clustering of all OSM+LoD2 building footprints with gap <= {GAP:.0f} m; keep clusters where majority of addr:housenumber points (assigned to nearest building) have addr:place=Czaryż; bbox = bounds of kept clusters + {MARGIN:.0f} m margin, rounded outward to whole metres',
    bbox_2180=dict(minx=bb[0], miny=bb[1], maxx=bb[2], maxy=bb[3]), bbox_wgs84=wgs(bb),
    center_2180=[round(cen[0], 1), round(cen[1], 1)], center_wgs84=list(common.T_INV.transform(*cen)),
    built_up_centroid_2180=[round(v, 1) for v in bcen], built_up_centroid_wgs84=list(common.T_INV.transform(*bcen)),
    brief_center_wgs84=[50.72145, 19.89049], brief_center_2180=place_xy['Czaryż (OSM place node)'],
    kept_clusters=[dict(id=l, **{k_: v for k_, v in clusters[l].items() if k_ != 'geom'}) for l in keep],
    core_only_bbox_2180=dict(minx=bb_core[0], miny=bb_core[1], maxx=bb_core[2], maxy=bb_core[3]),
    other_clusters=[dict(id=l, **{k_: v for k_, v in c.items() if k_ != 'geom'}, gap_to_czaryz_core_m=round(clusters[core]['geom'].distance(c['geom']))) for l, c in clusters.items() if l not in keep],
    places_2180=place_xy, places_vs_clusters=place_clu,
    osm_relations=rel)
json.dump(out, open(common.WORK / 'bbox.json', 'w'), indent=1, ensure_ascii=False)
print(json.dumps({k_: out[k_] for k_ in ('bbox_2180', 'bbox_wgs84', 'center_2180', 'center_wgs84', 'built_up_centroid_2180', 'kept_clusters', 'core_only_bbox_2180', 'places_vs_clusters')}, indent=1, ensure_ascii=False))
for c in out['other_clusters']: print(c['addr'], c['bounds'], 'gap', c['gap_to_czaryz_core_m'])
