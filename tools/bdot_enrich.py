"""v3: enrich public/assets with BDOT10k (data/work/bdot_clip.json, made by tools/bdot.py).
apply(OUT, E0, N0, H0) post-processes buildings.json, roads.json, meta.json and writes objects.json. Idempotent (reads the OSM/LoD2 based files
written by build_assets.py; roads are re-split from scratch only when 'surface' is not present yet, so call it once per build).
Standalone: uv run python tools/bdot_enrich.py"""
import json, math, collections
from pathlib import Path
import numpy as np
from shapely.geometry import Polygon, LineString, Point, box
from shapely.strtree import STRtree
ROOT = Path(__file__).resolve().parent.parent
FUNC = {  # funkcjaSzczegolowaBudynku -> short code
    'budynek jednorodzinny': 'house', 'budynek gospodarczy': 'farm', 'straż pożarna': 'fire_station', 'dom letniskowy': 'holiday_house',
    'obiekt handlowo-usługowy': 'shop', 'szklarnia lub cieplarnia': 'greenhouse'}
SURF = {'masa bitumiczna': 'asphalt', 'grunt naturalny': 'dirt', 'grunt stabilizowany': 'gravel', 'żwir': 'gravel', 'tłuczeń': 'gravel', 'kruszywo': 'gravel'}
MIN_RUN = 4          # road points; shorter surface runs are merged into the neighbour

def load():
    return json.load(open(ROOT / 'data/work/bdot_clip.json'))

def match_buildings(B, bd, E0, N0):
    loc = lambda c: [(e - E0, -(n - N0)) for e, n in c]
    polys = []; recs = []
    for x in bd['BUBD_A']:
        p = Polygon(loc(x['_c']))
        if not p.is_valid: p = p.buffer(0)
        polys.append(p); recs.append(x)
    tree = STRtree(polys); stats = collections.Counter(); out = []
    for b in B:
        p = Polygon(b['footprint']); best = None
        for j in tree.query(p):
            ia = p.intersection(polys[j]).area
            if ia > 0 and (best is None or ia > best[0]): best = (ia, j)
        ok = best and (best[0] / p.area >= 0.4 or best[0] / polys[best[1]].area >= 0.4)
        if not ok:
            b.update(func=None, floors=None, name=None); stats['unmatched'] += 1; continue
        x = recs[best[1]]; fs = x['funkcjaSzczegolowaBudynku']
        b['func'] = FUNC.get(fs, fs); b['funcPl'] = fs
        b['floors'] = int(x['liczbaKondygnacji']) if x.get('liczbaKondygnacji', '').isdigit() else None
        b['name'] = 'Remiza OSP / Świetlica Czaryż' if fs == 'straż pożarna' else (x.get('nazwa') or None)
        b['bdot'] = x['_id']; b['bdotOverlap'] = round(best[0] / p.area, 2)
        stats[b['func']] += 1
    return stats

def enrich_roads(R, bd, E0, N0):
    lines = []; attrs = []
    for x in bd['SKJZ_L']:
        lines.append(LineString(x['_c'])); attrs.append(x)
    tree = STRtree(lines); out = []; stats = collections.Counter()
    for r in R:
        pts = r['pts']; n = len(pts); tags = []
        for q in pts:
            P = Point(q[0] + E0, -q[2] + N0); j = tree.nearest(P)
            if lines[j].distance(P) <= 8:
                a = attrs[j]; w = a.get('szerokoscNawierzchni')
                tags.append((SURF.get(a['materialNawierzchni'], 'dirt' if 'grunt' in a['materialNawierzchni'] else None), float(w) if w else None, a.get('kategoriaZarzadzania'), a.get('klasaDrogi')))
            else: tags.append((None, None, None, None))
        # runs of identical tag, merge short runs
        runs = []
        for i, t in enumerate(tags):
            if runs and runs[-1][2] == t: runs[-1][1] = i
            else: runs.append([i, i, t])
        changed = True
        while changed and len(runs) > 1:
            changed = False
            for k, (a, b, t) in enumerate(runs):
                if b - a + 1 < MIN_RUN:
                    nb = runs[k - 1] if k > 0 else runs[k + 1]
                    nb[0] = min(nb[0], a); nb[1] = max(nb[1], b); del runs[k]; changed = True; break
            # merge equal neighbours
            m = [runs[0]]
            for run in runs[1:]:
                if run[2] == m[-1][2]: m[-1][1] = run[1]
                else: m.append(run)
            runs = m
        for a, b, (surf, w, cat, cls) in runs:
            e = dict(r); e['pts'] = pts[a:min(b + 2, n)]      # overlap one point so ribbons stay connected
            e['surface'] = surf
            if w: e['width'] = max(w, 3.0)
            if cat: e['category'] = cat
            if cls: e['class'] = cls
            out.append(e); stats[surf] += 1
    return out, stats

def objects(bd, E0, N0, ext):
    loc = lambda c: [[round(e - E0, 2), round(-(n - N0), 2)] for e, n in c]
    inb = lambda g: g.intersects(ext)
    O = dict(shrines=[], busStops=[], transformers=[], powerLines=[], water=[], park=[], streams=[])
    for x in bd.get('OIOR_P', []):
        if x['rodzaj'].startswith('figura'): O['shrines'].append(dict(kind='shrine_or_cross', x=loc(x['_c'])[0][0], z=loc(x['_c'])[0][1]))
    for x in bd.get('OIKM_P', []):
        if 'przystanek' in x['rodzaj']: O['busStops'].append(dict(name=x.get('nazwa'), x=loc(x['_c'])[0][0], z=loc(x['_c'])[0][1]))
    for x in bd.get('BUIT_P', []): O['transformers'].append(dict(x=loc(x['_c'])[0][0], z=loc(x['_c'])[0][1]))
    for x in bd.get('SULN_L', []):
        if inb(LineString(x['_c'])): O['powerLines'].append(dict(kind='medium_voltage', pts=loc(x['_c'])))
    for x in bd.get('PTWP_A', []):
        if inb(Polygon(x['_c'])): O['water'].append(dict(kind=x['rodzaj'], ring=loc(x['_c'])))
    for x in bd.get('KUSK_A', []): O['park'].append(dict(kind=x['rodzaj'], ring=loc(x['_c'])))
    for x in bd.get('SWRS_L', []):
        if inb(LineString(x['_c'])): O['streams'].append(dict(name=x.get('nazwa'), pts=loc(x['_c'])))
    return O

def apply(OUT, E0, N0, H0, ext_box, spawn_fn=None):
    bd = load()
    B = json.load(open(OUT / 'buildings.json')); bst = match_buildings(B, bd, E0, N0)
    R = json.load(open(OUT / 'roads.json')); R2, rst = enrich_roads(R, bd, E0, N0)
    json.dump(B, open(OUT / 'buildings.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    json.dump(R2, open(OUT / 'roads.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    O = objects(bd, E0, N0, ext_box); json.dump(O, open(OUT / 'objects.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    return dict(buildings=dict(bst), roads=dict((str(k), v) for k, v in rst.items()), objects={k: len(v) for k, v in O.items()}), B, R2


REMIZA_NAME = 'Remiza OSP / Świetlica Czaryż'

def spawn_at_remiza(B, R, trees_path, meta, near=(58.0, -8.5), look=(97.0, 0.5)):
    """Owner-confirmed view (Street View 2024-10): stand on the road ~10 m west of the X junction (67.6, -7.1), look east along the road to Balkow,
    the remiza/swietlica (BDOT 'straż pożarna', building with func == fire_station) is then front-right. Spawn = nearest road-centreline vertex to `near`."""
    fi = [b for b in B if b.get('func') == 'fire_station']
    assert len(fi) == 1, f'expected exactly one fire station, got {len(fi)}'
    f = fi[0]; fp = Polygon(f['footprint']); c = fp.centroid
    q = min((q for r in R if r['type'] not in ('path', 'footway') for q in r['pts']), key=lambda q: math.hypot(q[0] - near[0], q[2] - near[1]))
    dx, dz = look[0] - q[0], look[1] - q[2]; yaw = math.atan2(-dx, -dz)
    sp = dict(x=round(q[0], 2), z=round(q[2], 2), yaw=round(yaw, 4))
    others = [Polygon(b['footprint']) for b in B]
    assert not any(o.contains(Point(sp['x'], sp['z'])) for o in others)
    a_r = math.atan2(c.y - q[2], c.x - q[0]); a_l = math.atan2(dz, dx); rel = math.degrees((a_r - a_l + math.pi) % (2 * math.pi) - math.pi)
    return sp, dict(remiza=f['i'], dist_to_footprint=round(fp.distance(Point(q[0], q[2])), 1), dist_to_centroid=round(math.hypot(c.x - q[0], c.y - q[2]), 1),
                    remiza_bearing_vs_view_deg=round(rel, 1), nearest_building_m=round(min(o.distance(Point(q[0], q[2])) for o in others), 1),
                    landmark=dict(name=REMIZA_NAME, x=round(c.x, 1), z=round(c.y, 1)))
