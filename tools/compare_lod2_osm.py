import json,math,re,zipfile,collections
def f(lat,lon):
    a=6378137.0;fl=1/298.257222101;e2=fl*(2-fl);ep=e2/(1-e2);p=math.radians(lat);l=math.radians(lon-19)
    N=a/math.sqrt(1-e2*math.sin(p)**2);T=math.tan(p)**2;C=ep*math.cos(p)**2;A=l*math.cos(p)
    M=a*((1-e2/4-3*e2**2/64-5*e2**3/256)*p-(3*e2/8+3*e2**2/32+45*e2**3/1024)*math.sin(2*p)+(15*e2**2/256+45*e2**3/1024)*math.sin(4*p)-(35*e2**3/3072)*math.sin(6*p))
    return 500000+.9993*N*(A+(1-T+C)*A**3/6), -5300000+.9993*(M+N*math.tan(p)*(A*A/2+(5-T+9*C+4*C*C)*A**4/24))
z=zipfile.ZipFile('data/raw/lod2_2613.zip'); L=[]
for n in z.namelist():
    if 'M-34-40-D-d-1-3' in n:
        for b in re.split(r'<bldg:Building[ >]',z.read(n).decode())[1:]:
            q=[tuple(map(float,m)) for m in re.findall(r'<gml:pos [^>]*>([\d.]+) ([\d.]+)',b)]
            if q: xs,ys=zip(*q); L.append((min(xs),min(ys),max(xs),max(ys)))
hdr={}
for line in open('data/raw/nmt_2023.asc'):
    k=line.split()
    if len(k)!=2: break
    hdr[k[0].lower()]=float(k[1])
print('NMT',hdr)
x0=hdr.get('xllcorner',hdr.get('xllcenter'));y0=hdr.get('yllcorner',hdr.get('yllcenter'));x1=x0+hdr['ncols']*hdr['cellsize'];y1=y0+hdr['nrows']*hdr['cellsize']
d=json.load(open('data/raw/osm.json'))['elements']; O=[];c=collections.Counter()
for e in d:
    t=e.get('tags',{}); c['housenumber']+='addr:housenumber' in t; c['highway']+='highway' in t; c['highway z nazwa']+=('highway' in t and 'name' in t)
    if 'building' in t and 'bounds' in e:
        b=e['bounds']; p=f((b['minlat']+b['maxlat'])/2,(b['minlon']+b['maxlon'])/2)
        if x0<p[0]<x1 and y0<p[1]<y1:O.append(p)
miss=[p for p in O if not any(a-1<=p[0]<=u+1 and s-1<=p[1]<=v+1 for a,s,u,v in L)]
gone=[b for b in L if not any(b[0]-1<=p[0]<=b[2]+1 and b[1]-1<=p[1]<=b[3]+1 for p in O)]
print('LoD2',len(L),'OSM w arkuszu',len(O),'OSM bez LoD2',len(miss),'LoD2 bez OSM',len(gone)); print(dict(c))
v=f(50.7214546,19.8904861); print('srodek wsi OSM',v,'arkusz',x0,y0,x1,y1)
from itertools import groupby
print('LoD2 wg N co 250 m',sorted(collections.Counter(int(b[1]//250*250) for b in L).items()))
