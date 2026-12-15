"""Shared helpers: paths, LoD2 parsing (cached), OSM loading/projection."""
import json, zipfile, io, pickle, re
from pathlib import Path
from lxml import etree
from shapely.geometry import Polygon, LineString, Point, shape
from shapely.ops import unary_union, transform
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
RAW, WORK, PREVIEW = ROOT/'data/raw', ROOT/'data/work', ROOT/'data/preview'
WORK.mkdir(parents=True, exist_ok=True); PREVIEW.mkdir(parents=True, exist_ok=True)
T_FWD = Transformer.from_crs(4326, 2180, always_xy=True)
T_INV = Transformer.from_crs(2180, 4326, always_xy=True)
NS = {'bldg': 'http://www.opengis.net/citygml/building/2.0',
      'gen': 'http://www.opengis.net/citygml/generics/2.0',
      'gml': 'http://www.opengis.net/gml'}
B = '{%s}' % NS['bldg']; GEN = '{%s}' % NS['gen']; GML = '{%s}' % NS['gml']

def _ring(r):
    pts = [tuple(map(float, p.text.split())) for p in r.iter(GML+'pos')]
    return pts

def _polys(surface):
    out = []
    for pg in surface.iter(GML+'Polygon'):
        ext = pg.find(GML+'exterior'); 
        if ext is None: continue
        out.append((_ring(ext), [_ring(i) for i in pg.findall(GML+'interior')]))
    return out

def parse_lod2_sheet(data: bytes, sheet: str):
    res = []
    for _, el in etree.iterparse(io.BytesIO(data), tag=B+'Building'):
        attrs = {a.get('name'): a.findtext(GEN+'value') for a in el.findall(GEN+'stringAttribute')}
        ground, roof, wall = [], [], []
        for bs in el.findall(B+'boundedBy'):
            for kind, lst in (('GroundSurface', ground), ('RoofSurface', roof), ('WallSurface', wall)):
                for s in bs.findall(B+kind):
                    lst.extend(_polys(s))
        def mk(lst):
            ps = []
            for e, holes in lst:
                if len(e) >= 4:
                    p = Polygon([(x, y) for x, y, *_ in e], [[(x, y) for x, y, *_ in h] for h in holes if len(h) >= 4])
                    if not p.is_valid: p = p.buffer(0)
                    if not p.is_empty: ps.append(p)
            return unary_union(ps) if ps else None
        fp = mk(ground); src = 'ground'
        if fp is None or fp.area < 0.5:
            fp = mk(roof + wall); src = 'roof/wall'
            if fp is not None: fp = fp.buffer(0.01).buffer(-0.01)
        zs = [p[2] for e, _ in ground + roof + wall for p in e]
        rz = [p[2] for e, _ in roof for p in e]
        res.append(dict(id=attrs.get('buildingId') or el.get('{http://www.opengis.net/gml}id'), sheet=sheet,
                        attrs=attrs, footprint_src=src, n_roof=len(roof),
                        roofType=el.findtext(B+'roofType'),
                        zmin=min(zs) if zs else None, zmax=max(zs) if zs else None,
                        roof_zmax=max(rz) if rz else None,
                        geom=fp))
        el.clear()
    return res

def load_lod2(sheets=None, cache=True):
    """All LoD2 buildings of the zip (or selected sheets), cached as pickle."""
    cp = WORK/'lod2_all.pkl'
    if cache and sheets is None and cp.exists():
        return pickle.load(open(cp, 'rb'))
    out = []
    with zipfile.ZipFile(RAW/'lod2_2613.zip') as z:
        for n in sorted(z.namelist()):
            m = re.search(r'2613_(M-[^.]+)\.gml$', n)
            if not m: continue
            if sheets and m.group(1) not in sheets: continue
            if z.getinfo(n).file_size < 2000: continue
            out += parse_lod2_sheet(z.read(n), m.group(1))
    if cache and sheets is None: pickle.dump(out, open(cp, 'wb'))
    return out

def load_osm():
    return json.load(open(RAW/'osm.json'))['elements']

def osm_poly(e):
    g = e.get('geometry')
    if not g or len(g) < 4: return None
    xs, ys = T_FWD.transform([p['lon'] for p in g], [p['lat'] for p in g])
    p = Polygon(list(zip(xs, ys)))
    if not p.is_valid: p = p.buffer(0)
    return p

def osm_buildings(els=None):
    els = els or load_osm()
    out = []
    for e in els:
        t = e.get('tags', {})
        if e['type'] == 'way' and 'building' in t:
            p = osm_poly(e)
            if p is not None and not p.is_empty:
                out.append(dict(id=e['id'], tags=t, geom=p))
    return out

def osm_lines(els=None, key='highway'):
    els = els or load_osm()
    out = []
    for e in els:
        t = e.get('tags', {})
        if e['type'] == 'way' and key in t and e.get('geometry'):
            xs, ys = T_FWD.transform([p['lon'] for p in e['geometry']], [p['lat'] for p in e['geometry']])
            out.append(dict(id=e['id'], tags=t, geom=LineString(list(zip(xs, ys)))))
    return out

def osm_addr_points(els=None):
    """addr:housenumber features (nodes, or ways/buildings -> centroid)."""
    els = els or load_osm(); out = []
    for e in els:
        t = e.get('tags', {})
        if 'addr:housenumber' not in t: continue
        if e['type'] == 'node': x, y = T_FWD.transform(e['lon'], e['lat']); geom = Point(x, y)
        elif e['type'] == 'way': 
            p = osm_poly(e); 
            if p is None: continue
            geom = p.centroid
        else: continue
        out.append(dict(id=e['id'], type=e['type'], tags=t, geom=geom))
    return out
