"""BDOT10k (GUGiK, schemat 2021, powiat 2613) GML -> clipped JSON (data/work/bdot_clip.json).
Reads data/raw/bdot10k_2613/2613_GML.zip directly (streamed, never executed) with lxml iterparse; keeps features intersecting the village bbox (+margin).
Run: uv run python tools/bdot.py"""
import json, zipfile, re, collections, sys
from pathlib import Path
from lxml import etree
from shapely.geometry import Polygon, LineString, Point, box
ROOT = Path(__file__).resolve().parent.parent
ZIP = ROOT / 'data/raw/bdot10k_2613/2613_GML.zip'
OUTJ = ROOT / 'data/work/bdot_clip.json'
bb = json.load(open(ROOT / 'data/work/bbox.json'))['bbox_2180']
MARGIN = 100
CLIP = box(bb['minx'] - MARGIN, bb['miny'] - MARGIN, bb['maxx'] + MARGIN, bb['maxy'] + MARGIN)
GMLNS = '{http://www.opengis.net/gml/3.2}'; OT = '{urn:gugik:specyfikacje:gmlas:bazaDanychObiektowTopograficznych10k:2.0}'
SKIP = {'lokalnyId', 'przestrzenNazw', 'wersja', 'poczatekWersjiObiektu', 'oznaczenieZmiany', 'zrodloDanychGeometrycznych', 'kodKarto10k', 'kodKst', 'geometria'}

def pl(txt, dim): v = [float(t) for t in txt.split()]; return [(v[i], v[i + 1]) for i in range(0, len(v) - dim + 1, dim)]
def geom_of(el):
    g = el.find(OT + 'geometria')
    if g is None: return None
    for p in g.iter(GMLNS + 'Polygon'):
        ex = p.find(GMLNS + 'exterior'); pos = ex.find('.//' + GMLNS + 'posList')
        dim = int(pos.get('srsDimension') or p.get('srsDimension') or 2)
        return 'poly', pl(pos.text, dim), [pl(i.find('.//' + GMLNS + 'posList').text, dim) for i in p.findall(GMLNS + 'interior')]
    for p in g.iter(GMLNS + 'posList'):
        return 'line', pl(p.text, int(p.get('srsDimension') or 2)), []
    for p in g.iter(GMLNS + 'pos'):
        return 'pt', pl(p.text, 2), []
    return None

def main():
    z = zipfile.ZipFile(ZIP); out = {}; totals = {}
    for n in sorted(z.namelist()):
        m = re.search(r'__OT_([A-Z0-9]+_[ALP])\.xml$', n)
        if not m: continue
        cls = m.group(1); feats = []; tot = 0
        with z.open(n) as f:
            for _, el in etree.iterparse(f, tag=OT + 'OT_' + cls, huge_tree=True):
                tot += 1; g = geom_of(el)
                if g:
                    kind, c, holes = g
                    s = Polygon(c) if kind == 'poly' and len(c) >= 4 else LineString(c) if kind == 'line' and len(c) >= 2 else Point(c[0]) if kind == 'pt' else None
                    if s is not None and CLIP.intersects(s):
                        a = {ch.tag.replace(OT, ''): (ch.text or '').strip() for ch in el if isinstance(ch.tag, str) and ch.tag.replace(OT, '') not in SKIP and len(ch) == 0}
                        a['_id'] = el.findtext(OT + 'lokalnyId'); a['_kind'] = kind; a['_c'] = c; a['_holes'] = holes
                        feats.append(a)
                el.clear()
                while el.getprevious() is not None: del el.getparent()[0]
        totals[cls] = tot
        if feats: out[cls] = feats
        print(f'{cls}: {len(feats)} in clip / {tot} in powiat', flush=True)
    json.dump(out, open(OUTJ, 'w'), ensure_ascii=False, separators=(',', ':'))
if __name__ == '__main__': main()
