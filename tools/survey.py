"""v4: street-level survey -> compact derived attributes (public/assets/buildings.json `look`, fences.json, props.json).
Input (private, gitignored, never shipped): data/survey/streetview.json  {"buildings": [...], "street_objects": [...], "road_notes": [...]}
Output (public, derived attributes only; no free text and no dates): `look` per building, fences.json, props.json, meta.files.{fences,props}.
apply(OUT, E0, N0) is idempotent (rebuilds every derived field from the survey + the existing assets). Standalone: uv run python tools/survey.py
Frame: x = E - E0, z = -(N - N0).
"""
import json, math, re, zlib, collections
from pathlib import Path
from shapely.geometry import Polygon, LineString, Point, MultiLineString
from shapely.ops import substring, unary_union
from shapely.strtree import STRtree
from shapely import difference

ROOT = Path(__file__).resolve().parent.parent
SURVEY = ROOT / 'data/survey/streetview.json'
REMIZA = 11            # has a hand-built fence in src/buildings.ts: excluded from fences.json

WALL = {'tynk gładki': 'plaster', 'tynk baranek': 'baranek', 'cegła czerwona': 'brick_red', 'cegła biała/silikat': 'silicate',
        'pustak': 'block', 'beton': 'concrete', 'deski': 'wood', 'siding': 'siding', 'inne': 'plaster'}
ROOF = {'blachodachówka': 'blachodachowka', 'blacha trapezowa': 'trapez', 'dachówka ceramiczna': 'ceramic', 'dachówka betonowa': 'concrete_tile',
        'eternit': 'eternit', 'papa': 'papa', 'gont bitumiczny': 'shingle'}
FRAME = {'biały': (232, 232, 228), 'brązowy': (74, 46, 30), 'antracyt': (58, 61, 64), 'drewno': (138, 90, 53)}
DOOR = {'środek': 'center', 'z boku': 'side', 'brak': 'none', 'lewo': 'left', 'prawo': 'right'}
FENCE = {'betonowe ażurowe': 'concrete_openwork', 'panel metalowy': 'metal_panel', 'sztachety metalowe': 'metal_pickets', 'siatka': 'mesh',
         'drewniane': 'wood', 'murowane': 'brick', 'inne': 'wood', 'brak': 'none'}
ALONG = {'front': 'front', 'front+bok': 'front_side', 'bok': 'side'}
FARM_USE = {'stodoła', 'budynek gospodarczy', 'garaż'}
POLE_OFF = 1.4      # pole centre: asphalt edge + this
FENCE_OFF = 1.9     # fence line: road centre + hw + this
GATE = 3.6


def crc(*a):
    return zlib.crc32('|'.join(map(str, a)).encode())


def rnd(*a):
    return (crc(*a) % 100000) / 100000.0


def hex2rgb(h):
    h = h.lstrip('#')
    return [int(h[i:i + 2], 16) for i in (0, 2, 4)]


def col(c):
    """survey colour [hex, word] -> [r, g, b] or None"""
    if isinstance(c, list) and c and isinstance(c[0], str) and re.fullmatch(r'#[0-9a-fA-F]{6}', c[0]):
        return hex2rgb(c[0])
    return None


def accent_rgb(text):
    """wall accent that is drawn as window surrounds ("opaski") -> rgb or None; other accents (gable boards, stripes) are not shipped"""
    if not text or not re.search(r'opask|okładzin|panel|nadproż|wokół okien|przy oknach|obok okien', text): return None
    m = re.search(r'#[0-9a-fA-F]{6}', text)
    if m: return hex2rgb(m.group(0))
    for k, v in (('czerwon', (168, 69, 59)), ('brąz', (90, 58, 42)), ('żółt', (217, 183, 92)), ('ochr', (217, 183, 92)), ('beżow', (201, 185, 142)), ('biał', (242, 242, 239))):
        if k in text: return list(v)
    return None


def roof_guess(rc, key):
    """roof material from the colour alone (satellite-only entries): light grey -> eternit/trapez, red-brown -> tile, dark -> blachodachowka/trapez"""
    r, g, b = rc; lum = 0.3 * r + 0.59 * g + 0.11 * b; k = crc('rm', key) % 3
    if lum > 150 and abs(r - b) < 25: return ('eternit', 'trapez', 'eternit')[k]
    if r - b > 35: return ('blachodachowka', 'ceramic', 'blachodachowka')[k]
    return ('blachodachowka', 'trapez', 'blachodachowka')[k]


def survey_look(s):
    """derived `look` of one visible survey entry (None when nothing usable)"""
    conf = s['confidence']; L = {}
    w = s.get('walls') or {}; r = s.get('roof') or {}
    wm = WALL.get(w.get('material')); wc = col(w.get('color'))
    if wm and wc:
        L['wall'] = dict(mat=wm, rgb=wc)
    rm = ROOF.get(r.get('material')); rc = col(r.get('color'))
    if rc and not rm and not w:         # satellite-only entry: roof colour and shape, material guessed from the colour
        rm = roof_guess(rc, s['i'])
    if rm and rc:
        L['roof'] = dict(mat=rm, rgb=rc)
    if conf == 'low' or s.get('source') == 'satelita':
        return L or None
    if 'wall' in L:
        a = accent_rgb(w.get('accent')); pl = col(w.get('plinth'))
        if a: L['wall']['accent'] = a
        if pl: L['wall']['plinthRgb'] = pl
    if 'roof' in L:
        if r.get('chimneys') is not None: L['roof']['chimneys'] = int(r['chimneys'])
        if r.get('solar_panels') is not None: L['roof']['solar'] = bool(r['solar_panels'])
    fr = FRAME.get((s.get('windows') or {}).get('frame_color'))
    if fr: L['frames'] = list(fr)
    fa = s.get('facade_road') or {}
    d = DOOR.get(fa.get('door'))
    if d: L['door'] = d
    wps = fa.get('windows_per_storey')
    if wps and all(isinstance(v, int) for v in wps): L['windows'] = wps
    if fa.get('gable_to_road') is not None: L['gableToRoad'] = bool(fa['gable_to_road'])
    if s.get('storeys'): L['storeys'] = int(s['storeys'])
    ex = ' | '.join(s.get('extras') or []).lower()
    acc = (w.get('accent') or '').lower()
    flags = {}
    if re.search(r'ganek|wiatrołap', ex) and not re.search(r'(ganek|wiatrołap)[^|]*(od strony podwórza|z tyłu|od zachodu)', ex): flags['porch'] = 1
    if 'balkon' in ex and (s.get('storeys') or 1) >= 2: flags['balcony'] = 1
    if 'okna dachow' in ex or 'okno dachowe' in ex: flags['roofWindows'] = 1
    if 'bluszcz' in ex or 'bluszcz' in acc: flags['ivy'] = 1
    if flags: L['extras'] = flags
    f = s.get('fence_front')
    if f:
        ft = FENCE.get(f.get('type'), 'none'); fc = col(f.get('color'))
        if ft == 'none' or not fc:
            L['fence'] = dict(type='none')
        else:
            fd = dict(type=ft, rgb=fc, h=float(f.get('height_m') or 1.2), along=ALONG.get(f.get('along'), 'front'), gate=bool(f.get('gate')))
            if f.get('length_m'): fd['len'] = float(f['length_m'])
            L['fence'] = fd
    return L or None


def bcat(b):
    """house / farm class of an un-surveyed building from the BDOT function"""
    f = b.get('func')
    if f in ('farm', 'greenhouse'): return 'farm'
    if f in ('house', 'holiday_house', 'shop', 'fire_station'): return 'house'
    return 'farm' if (b['area'] < 60 or b['eave'] < 3.0) else 'house'


def build_looks(B, S):
    by = {s['i']: s for s in S['buildings']}
    looks, n_s = {}, collections.Counter()
    pool = {'house': [], 'farm': []}
    fence_pool = collections.defaultdict(list)       # type -> [(rgb, h)] from houses, high/medium
    house_fence_total = 0
    for s in S['buildings']:
        if not s['visible']: continue
        L = survey_look(s)
        cat = 'farm' if s.get('use') in FARM_USE else 'house'
        if L and 'wall' in L and 'roof' in L: pool[cat].append(L)
        if cat == 'house' and s['confidence'] != 'low' and L and 'fence' in L and L['fence']['type'] != 'none':
            house_fence_total += 1
            f = L['fence']
            fence_pool[f['type']].append((f.get('rgb'), f.get('h'), f.get('gate')))
    for s in S['buildings']:
        if not s['visible']: continue
        L = survey_look(s)
        if L and 0 <= s['i'] < len(B) and B[s['i']]['source'] != 'construction': looks[s['i']] = L; n_s[s['confidence']] += 1
    # surveyed entries that only know the roof (satellite) borrow a sampled wall; marked d=2 (roof surveyed, wall sampled)
    n_p = 0
    for b in B:
        L = looks.get(b['i'])
        if L and 'wall' not in L and b['source'] != 'construction':
            P = pool[bcat(b)]; pick = P[crc('look', b['id']) % len(P)]
            j = (rnd('jit', b['id']) - 0.5) * 0.08
            L['wall'] = dict(mat=pick['wall']['mat'], rgb=[max(0, min(255, int(round(v * (1 + j))))) for v in pick['wall']['rgb']])
            L['d'] = 2; n_p += 1
    # sampled defaults for everything else
    n_d = 0
    for b in B:
        i = b['i']
        if i in looks or b['source'] == 'construction': continue
        cat = bcat(b); P = pool[cat]
        pick = P[crc('look', b['id']) % len(P)]
        j = (rnd('jit', b['id']) - 0.5) * 0.08
        jit = lambda c: [max(0, min(255, int(round(v * (1 + j))))) for v in c]
        L = dict(wall=dict(mat=pick['wall']['mat'], rgb=jit(pick['wall']['rgb'])), roof=dict(mat=pick['roof']['mat'], rgb=jit(pick['roof']['rgb'])), d=1)
        if 'chimneys' in pick['roof']: L['roof']['chimneys'] = pick['roof']['chimneys']
        looks[i] = L; n_d += 1
    return looks, dict(surveyed=dict(n_s), roof_only_wall_sampled=n_p, defaults=n_d, pool={k: len(v) for k, v in pool.items()}), fence_pool, house_fence_total


# ============================================================ geometry helpers
def tangent_at(line, s):
    a = line.interpolate(max(0, s - 1.0)); b = line.interpolate(min(line.length, s + 1.0))
    dx, dz = b.x - a.x, b.y - a.y; l = math.hypot(dx, dz) or 1
    return dx / l, dz / l


def side_of(line, p):
    """+1 = left of the line direction (shapely offset_curve > 0), -1 right"""
    s = line.project(Point(p)); q = line.interpolate(s); tx, tz = tangent_at(line, s)
    return 1 if tx * (p[1] - q.y) - tz * (p[0] - q.x) > 0 else -1


def lines_of(g):
    if g.is_empty: return []
    if g.geom_type == 'LineString': return [g]
    if g.geom_type in ('MultiLineString', 'GeometryCollection'):
        return [x for gg in g.geoms for x in lines_of(gg)]
    return []


def fence_lines(B, R, looks, fence_pool, Fx):
    """fence polylines for surveyed (high/medium) and un-surveyed house buildings"""
    S = Fx['survey']
    roads = [(r, LineString([(p[0], p[2]) for p in r['pts']])) for r in R if r['type'] != 'track' and len(r['pts']) > 1]
    foot = {b['i']: Polygon(b['footprint']) for b in B}
    fkeys = list(foot)
    ftree = STRtree([foot[k] for k in fkeys])
    road_buf = [LineString([(p[0], p[2]) for p in r['pts']]).buffer(r['width'] / 2 + 0.6) for r in R if len(r['pts']) > 1]     # every road, tracks included
    cand = []     # dict(i, road index, side, t0, t1, tc, type, rgb, h, gate, src, door)
    by = {s['i']: s for s in S['buildings']}
    for b in B:
        i = b['i']; src = None
        if i == REMIZA or b['source'] == 'construction': continue
        L = looks.get(i, {}); f = L.get('fence')
        s = by.get(i)
        if s and s['visible'] and s['confidence'] != 'low' and f is not None:
            if f['type'] == 'none' or f.get('along') == 'side': continue
            src = 's'
        elif (s is None or not s['visible'] or s['confidence'] == 'low') and b.get('func') == 'house':
            # un-surveyed house: default type distribution (incl. "no fence") from the surveyed houses
            tot = sum(len(v) for v in fence_pool.values()) + Fx['n_nofence']
            k = crc('fence', b['id']) % tot; f = None
            for t in sorted(fence_pool):
                if k < len(fence_pool[t]): 
                    rgb, h, gt = fence_pool[t][k]; f = dict(type=t, rgb=rgb, h=h, gate=bool(gt), along='front'); break
                k -= len(fence_pool[t])
            if f is None or f['type'] == 'none' or not f.get('rgb'): continue
            src = 'd'
        else:
            continue
        fp = foot[i]; c = fp.centroid
        best = min(range(len(roads)), key=lambda k: roads[k][1].distance(fp))
        asph = [k for k in range(len(roads)) if roads[k][0].get('surface') == 'asphalt']
        if asph:     # houses face the asphalt road unless a dirt road is clearly nearer
            ba = min(asph, key=lambda k: roads[k][1].distance(fp))
            if roads[ba][1].distance(fp) <= roads[best][1].distance(fp) + 10: best = ba
        r, rl = roads[best]
        dist = rl.distance(fp)
        if dist > (35 if src == 'd' else 60): continue
        sd = side_of(rl, (c.x, c.y))
        # frontage range along the road
        ts = [rl.project(Point(p)) for p in b['footprint']]
        t0, t1 = min(ts), max(ts); tc = (t0 + t1) / 2
        if f.get('len'):
            half = f['len'] / 2
        else:
            half = (t1 - t0) / 2 + 4
        a, z = max(0.0, tc - half), min(rl.length, tc + half)
        if z - a < 3: continue
        cand.append(dict(i=i, ri=best, sd=sd, a=a, z=z, tc=tc, f=f, src=src, d=r['width'] / 2 + FENCE_OFF, rl=rl, door=L.get('door')))
    # trim neighbours at the midpoint between their frontage centres (same road, same side)
    groups = collections.defaultdict(list)
    for cd in cand: groups[(cd['ri'], cd['sd'])].append(cd)
    for g in groups.values():
        g.sort(key=lambda c: c['tc'])
        for p, q in zip(g, g[1:]):
            if p['z'] > q['a']:
                m = max(q['a'], min(p['z'], (p['tc'] + q['tc']) / 2)) if q['a'] < p['z'] else q['a']
                p['z'] = min(p['z'], m); q['a'] = max(q['a'], m)
    out = []
    for cd in cand:
        if cd['z'] - cd['a'] < 3: continue
        seg = substring(cd['rl'], cd['a'], cd['z'])
        if seg.length < 3: continue
        off = seg.offset_curve(cd['sd'] * cd['d'])
        # offset_curve may go the other way depending on the library convention: keep the side that is nearer to the building
        alt = seg.offset_curve(-cd['sd'] * cd['d'])
        c = foot[cd['i']].centroid
        ls = lines_of(off) or lines_of(alt)
        if not ls: continue
        o1 = min(lines_of(off), key=lambda x: -x.length) if lines_of(off) else None
        o2 = min(lines_of(alt), key=lambda x: -x.length) if lines_of(alt) else None
        if o1 is not None and o2 is not None and o2.distance(c) < o1.distance(c): o1 = o2
        line = o1 if o1 is not None else o2
        # gate gap: opposite the door (centre of the frontage) when the fence has a gate
        pieces = [line]
        if cd['f'].get('gate') or cd['src'] == 'd':
            gc = line.project(Point(c.x, c.y))
            if cd['door'] in ('left', 'right'): gc += (-1 if cd['door'] == 'left' else 1) * 0.3 * line.length
            g0, g1 = max(0, gc - GATE / 2), min(line.length, gc + GATE / 2)
            pieces = [p for p in (substring(line, 0, g0) if g0 > 0.2 else None, substring(line, g1, line.length) if g1 < line.length - 0.2 else None) if p is not None]
        for p in pieces:
            cd.setdefault('pieces', []).extend(lines_of(p))
        out.append(cd)
    # clip against all footprints (+0.4 m) and road bodies; then cross-fence overlaps
    rects = [(foot[k].buffer(0.4)) for k in fkeys]
    res = []
    for cd in out:
        for p in cd.get('pieces', []):
            for k in ftree.query(p.buffer(1.0)): p = difference(p, rects[k]) if not p.is_empty else p
            for rb in road_buf:
                if not p.is_empty and p.intersects(rb): p = difference(p, rb)
            for q in lines_of(p):
                if q.length >= 2.5: res.append((cd, q))
    final = []
    for n, (cd, q) in enumerate(res):
        for m, (cd2, q2) in enumerate(res):
            if m >= n or cd2['i'] == cd['i'] or q.is_empty: continue
            ov = q.intersection(q2.buffer(0.7))
            if ov.length > 0.3: q = difference(q, q2.buffer(0.7))
        for z in lines_of(q):
            if z.length >= 2.5: final.append((cd, z))
    return final


# ============================================================ poles, wires, signs
def build_props(B, R, O, S, E0, N0, T_FWD):
    loc = lambda lat, lon: (lambda e, n: (e - E0, -(n - N0)))(*T_FWD.transform(lon, lat))
    roads = [(r, LineString([(p[0], p[2]) for p in r['pts']])) for r in R if r.get('surface') == 'asphalt' and len(r['pts']) > 1]
    foot = [Polygon(b['footprint']) for b in B if b['source'] != 'construction']
    ftree = STRtree(foot)
    fall = [p.buffer(1.2) for p in foot]
    near_b = lambda pt, d: any(foot[k].distance(Point(pt)) <= d for k in ftree.query(Point(pt).buffer(d)))
    anchors = []
    for o in S['street_objects']:
        if o.get('lat') is None: continue
        t = o['type']; det = (o.get('details') or '').lower()
        if t in ('słup energetyczny betonowy', 'latarnia'):
            anchors.append(dict(xy=loc(o['lat'], o['lon']), compass=o.get('side'), lamp=(t == 'latarnia' or bool(re.search(r'lamp|latarni', det)))))
    for o in S.get('poles', []):        # round 2 pole inventory (R0, R1, R16); same pole as a street_object anchor when < 6 m apart
        xy = loc(*o['at'])
        if any(math.hypot(xy[0] - a['xy'][0], xy[1] - a['xy'][1]) < 6 for a in anchors): continue
        anchors.append(dict(xy=xy, compass=o.get('side'), lamp=bool(o.get('lamp'))))
    poles = []     # dict(x, z, lamp, ri, s, src)
    taken = []
    def ok_at(x, z):
        return not any(f.contains(Point(x, z)) for k in ftree.query(Point(x, z).buffer(1.3)) for f in [fall[k]])
    per_road = collections.defaultdict(list)
    for a in anchors:
        k = min(range(len(roads)), key=lambda k: roads[k][1].distance(Point(a['xy'])))
        if roads[k][1].distance(Point(a['xy'])) <= 20: per_road[k].append(a)
    for k, (r, rl) in enumerate(roads):
        hw = r['width'] / 2; off = hw + POLE_OFF
        def anchor_side(a):
            # the survey's compass side of the road (N/S/E/W); falls back to the geometric side when the road runs along that axis
            v = dict(N=(0, -1), S=(0, 1), E=(1, 0), W=(-1, 0)).get(a.get('compass'))
            s0 = rl.project(Point(a['xy'])); tx, tz = tangent_at(rl, s0)
            d = (-tz * v[0] + tx * v[1]) if v else 0
            return (1 if d > 0 else -1) if abs(d) > 0.3 else side_of(rl, a['xy'])
        an = sorted(((rl.project(Point(a['xy'])), anchor_side(a), a) for a in per_road[k]), key=lambda t: t[0])
        sides = [sd for _, sd, _ in an]
        if sides: dflt = 1 if sides.count(1) >= sides.count(-1) else -1
        else:
            cnt = {1: 0, -1: 0}
            for s0 in range(0, int(rl.length), 10):
                q = rl.interpolate(s0)
                for j in ftree.query(Point(q.x, q.y).buffer(35)):
                    c = foot[j].centroid; cnt[side_of(rl, (c.x, c.y))] += 1
            dflt = 1 if cnt[1] >= cnt[-1] else -1
        def put(s, sd, lamp, src):
            q = rl.interpolate(s); tx, tz = tangent_at(rl, s); nx, nz = -tz, tx     # left normal in (x, z) plane
            x, z = q.x + nx * sd * off, q.y + nz * sd * off
            if not ok_at(x, z): return False
            poles.append(dict(x=x, z=z, lamp=lamp, ri=k, s=s, sd=sd, src=src, dx=-nx * sd, dz=-nz * sd))
            return True
        for s, sd, a in an: put(s, sd, a['lamp'], 's')
        # fill both ways from the first anchor (or from the start)
        s0 = an[0][0] if an else 8.0
        pos = []
        s = s0 - (36 + 4 * rnd('sp', k, 0))
        while s > 0: pos.append(s); s -= 35 + 5 * rnd('sp', k, int(s))
        s = s0 + (36 + 4 * rnd('sp', k, 1)) if an else s0
        if not an: pos.append(s0)
        while s < rl.length: pos.append(s); s += 35 + 5 * rnd('sp', k, int(s))
        for s in pos:
            q = rl.interpolate(s)
            if not near_b((q.x, q.y), 90): continue
            if any(abs(p['s'] - s) < 14 and p['ri'] == k for p in poles): continue
            if any(math.hypot(p['x'] - q.x, p['z'] - q.y) < 14 for p in poles): continue
            near = min(an, key=lambda t: abs(t[0] - s))[1] if an else dflt
            put(s, near, rnd('lamp', k, int(s)) < 0.33, 'd')
    # dedupe poles of different road entries (junction ends)
    keep = []
    for p in sorted(poles, key=lambda p: p['src'] != 's'):
        if any(math.hypot(p['x'] - q['x'], p['z'] - q['z']) < 9 for q in keep): continue
        keep.append(p)
    poles = keep
    # wires: consecutive poles on a road, then link road ends
    wires = set()
    for k in range(len(roads)):
        ps = sorted([i for i, p in enumerate(poles) if p['ri'] == k], key=lambda i: poles[i]['s'])
        for a, b in zip(ps, ps[1:]):
            d = math.hypot(poles[a]['x'] - poles[b]['x'], poles[a]['z'] - poles[b]['z'])
            if 8 < d <= 62: wires.add((a, b))
        for ends in ((ps[:1]), (ps[-1:])):
            for a in ends:
                cands = [(math.hypot(poles[a]['x'] - q['x'], poles[a]['z'] - q['z']), j) for j, q in enumerate(poles) if q['ri'] != k]
                if cands:
                    d, j = min(cands)
                    if d <= 55 and (min(a, j), max(a, j)) not in wires: wires.add((min(a, j), max(a, j)))
    # wires never cross a building
    def clear(a, b):
        sg = LineString([(poles[a]['x'], poles[a]['z']), (poles[b]['x'], poles[b]['z'])])
        return not any(foot[k].distance(sg) < 0.8 for k in ftree.query(sg.buffer(0.8)))
    wires = {w for w in wires if clear(*w)}
    # signs (survey)
    C = (67.6, -7.1)      # crossroads centre (same junction as meta.spawn)
    allroads = [(r, LineString([(p[0], p[2]) for p in r['pts']])) for r in R if len(r['pts']) > 1]
    arms = []     # tangents of the asphalt roads through the junction (angle mod pi -> (tx, tz, hw))
    for r, rl in roads:
        if rl.distance(Point(C)) < 8:
            sp = rl.project(Point(C)); tx, tz = tangent_at(rl, sp); arms.append((tx, tz, r['width'] / 2))
    a1 = arms[0]; a2 = max(arms, key=lambda a: abs(a[0] * a1[1] - a[1] * a1[0]))      # two roughly crossing roads
    sinq = abs(a1[0] * a2[1] - a1[1] * a2[0]) or 1.0
    def corner(sx, sz):
        # outside corner of the junction nearest to the compass direction (sx, sz): 4 candidates C +- al*u1 +- be*u2, beyond both road edges + 1.5 m
        al, be = (a2[2] + 1.5) / sinq, (a1[2] + 1.5) / sinq
        cs = [(C[0] + i * al * a1[0] + j * be * a2[0], C[1] + i * al * a1[1] + j * be * a2[1]) for i in (-1, 1) for j in (-1, 1)]
        q = max(cs, key=lambda q: (q[0] - C[0]) * sx + (q[1] - C[1]) * sz)
        return (C[0] + (q[0] - C[0]) * 1.3, C[1] + (q[1] - C[1]) * 1.3)
    face = lambda p, q: math.atan2(q[0] - p[0], q[1] - p[1])
    signs = []
    for o in S['street_objects']:
        if o['type'] != 'znak drogowy' or o.get('lat') is None: continue
        det = o['details']
        p = loc(o['lat'], o['lon'])
        if 'B-33' in det:
            near = min(allroads, key=lambda t: t[1].distance(Point(p)))
            s = near[1].project(Point(p)); tx, tz = tangent_at(near[1], s)
            if tx > 0: tx, tz = -tx, -tz      # face the traffic arriving from the junction (west)
            signs.append(dict(kind='speed', text='20', x=round(p[0], 2), z=round(p[1], 2), yaw=round(math.atan2(tx, tz), 3)))
        elif 'W. Czaryska' in det:
            q = corner(-1, 1); signs.append(dict(kind='direction', text='W. Czaryska 1,5', arrow='left', x=round(q[0], 2), z=round(q[1], 2), yaw=round(face(q, C), 3)))
        elif 'Secemin' in det:
            q = corner(-1, -1); signs.append(dict(kind='direction', text='Secemin / Bałków', arrow='left', x=round(q[0], 2), z=round(q[1], 2), yaw=round(face(q, C), 3)))
        elif 'Czaryż' in det:
            near = min(allroads, key=lambda t: t[1].distance(Point(p)))
            s = near[1].project(Point(p)); tx, tz = tangent_at(near[1], s)
            signs.append(dict(kind='village', text='Czaryż', x=round(p[0], 2), z=round(p[1], 2), yaw=round(math.atan2(tx, tz), 3)))
    # the second NW direction sign in the survey ("S…/B…") is the same sign as 'Secemin / Bałków' (same spot): not duplicated
    pv = []
    for o in S['street_objects']:
        if o['type'] == 'inne' and 'fotowolta' in (o.get('details') or '') and o.get('lat') is not None:
            p = loc(o['lat'], o['lon'])
            big = 'farma' in o['details']
            near = min(allroads, key=lambda t: t[1].distance(Point(p)))
            tx, tz = tangent_at(near[1], near[1].project(Point(p)))
            # panels face south (+z); small array: one row along the road
            pv.append(dict(x=round(p[0], 2), z=round(p[1], 2), yaw=round(0.0 if big else math.atan2(tz, tx) * 0, 3), cols=10 if big else 5, rows=3 if big else 1, big=int(big)))
    # BDOT objects: shrines and bus stops, turned to the nearest road
    def to_road(o):
        near = min(allroads, key=lambda t: t[1].distance(Point(o['x'], o['z'])))
        q = near[1].interpolate(near[1].project(Point(o['x'], o['z'])))
        return round(math.atan2(q.x - o['x'], q.y - o['z']), 3)
    shr = [dict(x=o['x'], z=o['z'], yaw=to_road(o)) for o in O.get('shrines', [])]
    bus = [dict(x=o['x'], z=o['z'], yaw=to_road(o)) for o in O.get('busStops', [])]
    # stork nest: on the pole nearest to the surveyed nest position (< 8 m)
    stork = set()
    for it in S.get('street_items', []):
        if 'bocian' in (it.get('details') or '') and poles:
            xy = loc(*it['at']); k = min(range(len(poles)), key=lambda k: math.hypot(poles[k]['x'] - xy[0], poles[k]['z'] - xy[1]))
            if math.hypot(poles[k]['x'] - xy[0], poles[k]['z'] - xy[1]) < 8: stork.add(k)
    boards = []
    for it in S.get('street_items', []):
        if it.get('type') == 'tablica ogłoszeń':
            xy = loc(*it['at']); near = min(allroads, key=lambda t: t[1].distance(Point(xy)))
            q = near[1].interpolate(near[1].project(Point(xy)))
            boards.append(dict(x=round(xy[0], 2), z=round(xy[1], 2), yaw=round(math.atan2(q.x - xy[0], q.y - xy[1]), 3)))
    P = dict(poles=[dict(x=round(p['x'], 2), z=round(p['z'], 2), lamp=int(bool(p['lamp'])), dx=round(p['dx'], 3), dz=round(p['dz'], 3), **(dict(stork=1) if k_ in stork else {})) for k_, p in enumerate(poles)],
             wires=sorted([list(map(int, w)) for w in wires]), signs=signs, pv=pv, shrines=shr, busStops=bus, boards=boards)
    return P


def survey_fence_segments(B, R, S, E0, N0, T_FWD):
    """round-2 fence segments (R0/R1/R16) -> (fence dicts, hedge dicts). Straight runs lat/lon -> local, gate gaps cut out, trimmed against footprints and road bodies."""
    loc = lambda lat, lon: (lambda e, n: (e - E0, -(n - N0)))(*T_FWD.transform(lon, lat))
    foot = unary_union([Polygon(b['footprint']).buffer(0.3) for b in B])
    roadbody = unary_union([LineString([(p[0], p[2]) for p in r['pts']]).buffer(r['width'] / 2 + 0.1) for r in R if len(r['pts']) > 1])
    block = unary_union([foot, roadbody])
    fences, hedges = [], []
    rls = [(LineString([(p[0], p[2]) for p in r['pts']]), r['width'] / 2) for r in R if len(r['pts']) > 1 and r['type'] != 'track']
    def snap(a, b, want):
        """survey coordinates are good to a few metres: a run that lands inside / too close to the road is pushed away from the centre line (towards its own side) to `want` m beyond the edge"""
        mid = Point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        rl, hw = min(rls, key=lambda t: t[0].distance(mid))
        d = rl.distance(mid)
        if d > hw + 8 or d >= hw + want - 0.2: return a, b
        sp = rl.project(mid); q = rl.interpolate(sp); q2 = rl.interpolate(min(sp + 1, rl.length))
        tx, tz = q2.x - q.x, q2.y - q.y; tl = math.hypot(tx, tz) or 1; nx, nz = -tz / tl, tx / tl
        sd = 1 if (mid.x - q.x) * nx + (mid.y - q.y) * nz >= 0 else -1
        k = hw + want - d
        return (a[0] + nx * sd * k, a[1] + nz * sd * k), (b[0] + nx * sd * k, b[1] + nz * sd * k)
    for sg in S.get('fence_segments', []):
        a, b = loc(*sg['from']), loc(*sg['to'])
        a, b = snap(a, b, 1.2 if sg['type'] == 'żywopłot' else FENCE_OFF); ln = LineString([a, b])
        if ln.length < 0.5: continue
        c = col(sg.get('color')) or [140, 140, 135]; h = float(sg.get('height_m') or 1.2)
        if sg['type'] == 'żywopłot':
            pc = ln.difference(block)
            for g in ([pc] if pc.geom_type == 'LineString' else list(getattr(pc, 'geoms', []))):
                if g.length >= 1: hedges.append(dict(kind='hedge', h=round(min(h, 6.0), 2), rgb=c, pts=[[round(x, 2), round(z, 2)] for x, z in g.coords]))
            continue
        ft = FENCE.get(sg['type'])
        if not ft or ft == 'none': continue
        cut = unary_union([block] + [Point(loc(*g_['at'])).buffer(max(float(g_.get('width_m') or 1.0), 1.0) / 2 + 0.2) for g_ in sg.get('gates', [])])
        pc = ln.difference(cut)
        bi_ = sg.get('belongs_to_i')
        prior = [LineString(f['pts']).buffer(0.4) for f in fences if f['i'] != (bi_ if bi_ not in (None, REMIZA) else -1) or bi_ in (None, REMIZA)]
        if prior: pc = pc.difference(unary_union(prior))
        for g in ([pc] if pc.geom_type == 'LineString' else list(getattr(pc, 'geoms', []))):
            if g.length >= 0.8:
                fences.append(dict(i=sg.get('belongs_to_i') if sg.get('belongs_to_i') not in (None, REMIZA) else -1, type=ft, h=round(h, 2), rgb=c, src='r2',
                                   pts=[[round(x, 2), round(z, 2)] for x, z in g.coords]))
    for v in S.get('vegetation', []):
        if v['type'] not in ('rząd tui', 'krzewy'): continue       # single trees / tree rows are already in trees.bin (lidar)
        a, b = snap(*(loc(*v['from']), loc(*v['to'])), 1.2); ln = LineString([a, b])
        pc = ln.difference(block)
        for g in ([pc] if pc.geom_type == 'LineString' else list(getattr(pc, 'geoms', []))):
            if g.length >= 1: hedges.append(dict(kind='thuja' if v['type'] == 'rząd tui' else 'shrub', h=round(min(float(v.get('height_m') or 2.0), 6.0), 2), rgb=None, pts=[[round(x, 2), round(z, 2)] for x, z in g.coords]))
    return fences, hedges


def apply(OUT, E0, N0):
    from common import T_FWD
    S = json.load(open(SURVEY))
    B = json.load(open(OUT / 'buildings.json')); R = json.load(open(OUT / 'roads.json')); O = json.load(open(OUT / 'objects.json'))
    for s_ in S['buildings']:       # survey id 1001 = the house that is not in the BDOT/LoD2 data (appended by build_assets)
        if s_['i'] == 1001:
            s_['i'] = next((b['i'] for b in B if b['id'] == 'survey_1001'), -1)
    looks, lst, fpool, hft = build_looks(B, S)
    for b in B:
        b.pop('look', None)
        if b['i'] in looks: b['look'] = looks[b['i']]
    json.dump(B, open(OUT / 'buildings.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    # house fences that the survey records as "none" count in the default distribution
    nofence = sum(1 for s in S['buildings'] if s['visible'] and s['confidence'] != 'low' and s.get('use') not in FARM_USE and s.get('fence_front') and s['fence_front'].get('type') == 'brak')
    pieces = fence_lines(B, R, looks, fpool, dict(survey=S, n_nofence=nofence))
    fences = []; lens = collections.Counter(); cnt = collections.Counter()
    r2f, hedges = survey_fence_segments(B, R, S, E0, N0, T_FWD)
    r2zone = unary_union([LineString(f['pts']).buffer(2.5) for f in r2f]) if r2f else None
    r2i = {f['i'] for f in r2f if f['i'] >= 0}
    def _pieces():
        for cd, ln in pieces:
            if cd['i'] in r2i: continue                     # this building's fence is surveyed in round 2
            if r2zone is not None:
                ln = ln.difference(r2zone)
                for g in ([ln] if ln.geom_type == 'LineString' else list(getattr(ln, 'geoms', []))):
                    if g.length >= 1.5: yield cd, g
            else: yield cd, ln
    pieces = list(_pieces())
    for f in r2f:
        fences.append(f); lens[f['type']] += LineString(f['pts']).length; cnt[f['type']] += 1
    for cd, ln in pieces:
        f = cd['f']
        co = [[round(x, 2), round(z, 2)] for x, z in ln.coords]
        fences.append(dict(i=cd['i'], type=f['type'], h=round(float(f.get('h') or 1.2), 2), rgb=f['rgb'], src=cd['src'], pts=co))
        lens[f['type']] += ln.length; cnt[f['type']] += 1
    json.dump(dict(fences=fences), open(OUT / 'fences.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    P = build_props(B, R, O, S, E0, N0, T_FWD)
    P['veg'] = hedges
    json.dump(P, open(OUT / 'props.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    meta = json.load(open(OUT / 'meta.json')); meta['files']['fences'] = 'fences.json'; meta['files']['props'] = 'props.json'
    json.dump(meta, open(OUT / 'meta.json', 'w'), ensure_ascii=False, indent=1)
    stats = dict(looks=lst, fences=dict(count=dict(cnt), length_m={k: round(v, 1) for k, v in lens.items()}, buildings=len({cd['i'] for cd, _ in pieces}),
                                          surveyed=len({cd['i'] for cd, _ in pieces if cd['src'] == 's'})),
                 poles=len(P['poles']), lamps=sum(p['lamp'] for p in P['poles']), wires=len(P['wires']), signs=len(P['signs']), pv=len(P['pv']),
                 shrines=len(P['shrines']), busStops=len(P['busStops']), boards=len(P['boards']), veg=collections.Counter(v['kind'] for v in hedges), storks=sum(1 for p in P['poles'] if p.get('stork')), r2_fences=len(r2f))
    return stats


if __name__ == '__main__':
    import sys
    sys.path.insert(0, str(Path(__file__).parent))
    meta = json.load(open(ROOT / 'public/assets/meta.json'))
    print(json.dumps(apply(ROOT / 'public/assets', meta['origin']['E0'], meta['origin']['N0']), indent=1, ensure_ascii=False))
