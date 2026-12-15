"""Task 4: highways and addr:housenumber inside the village bbox -> data/work/roads_addr.json"""
import json, sys, collections
from shapely.geometry import box
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
import common
bb = json.load(open(common.WORK / 'bbox.json'))['bbox_2180']; B = box(bb['minx'], bb['miny'], bb['maxx'], bb['maxy'])
els = common.load_osm()
H = common.osm_lines(els)
types = collections.defaultdict(lambda: dict(ways=0, length_m=0.0, surfaces=collections.Counter()))
named = []; tagkeys = collections.Counter(); allw = collections.Counter()
for h in H:
    allw[h['tags']['highway']] += 1
    g = h['geom'].intersection(B)
    if g.is_empty: continue
    t = types[h['tags']['highway']]; t['ways'] += 1; t['length_m'] += g.length; t['surfaces'][h['tags'].get('surface', '?')] += 1
    tagkeys.update(h['tags'].keys())
    if any(k in h['tags'] for k in ('name', 'ref', 'addr:street', 'official_name', 'alt_name')): named.append(h['id'])
A = [a for a in common.osm_addr_points(els) if B.contains(a['geom'])]
byp = collections.Counter((a['tags'].get('addr:place'), a['type']) for a in A)
cz = [a for a in A if a['tags'].get('addr:place') == 'Czaryż']
nums = sorted(a['tags']['addr:housenumber'] for a in cz)
dup = [k for k, v in collections.Counter(nums).items() if v > 1]
out = dict(highway_by_type_in_bbox={k: dict(ways=v['ways'], length_m=round(v['length_m']), surfaces=dict(v['surfaces'])) for k, v in types.items()},
           total_highway_length_m=round(sum(v['length_m'] for v in types.values())), highway_ways_total_in_query=dict(allw),
           ways_with_name_ref_or_street=named, highway_tag_keys_in_bbox=dict(tagkeys),
           addr_points_in_bbox_by_place_and_type={f'{k[0]}|{k[1]}': v for k, v in byp.items()},
           czaryz_addr_count_in_bbox=len(cz), czaryz_addr_with_addr_street=sum('addr:street' in a['tags'] for a in cz),
           czaryz_housenumbers=nums, duplicate_housenumbers=dup,
           czaryz_addr_points=[dict(id=a['id'], type=a['type'], housenumber=a['tags']['addr:housenumber'], xy_2180=[round(a['geom'].x, 1), round(a['geom'].y, 1)],
                                    wgs84=[round(v, 6) for v in common.T_INV.transform(a['geom'].x, a['geom'].y)]) for a in cz])
json.dump(out, open(common.WORK / 'roads_addr.json', 'w'), indent=1, ensure_ascii=False)
print(json.dumps({k: v for k, v in out.items() if k != 'czaryz_addr_points'}, indent=1, ensure_ascii=False))
