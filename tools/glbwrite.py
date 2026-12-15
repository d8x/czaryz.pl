"""Minimal GLB writer (no external deps) with custom vertex attributes (_BUILDING, _FACADE) and a read-back verifier."""
import json, struct
import numpy as np

FLOAT, UINT = 5126, 5125


def write_glb(path, meshes, materials):
    """meshes: list of dict(name, material(int), attrs={glTF attr name: ndarray (n,k) float32}, indices=ndarray uint32).
    Attribute names are used verbatim (POSITION, NORMAL, TEXCOORD_0, COLOR_0, _BUILDING, _FACADE)."""
    blob = bytearray(); views = []; accs = []; gl_meshes = []; nodes = []
    TYPES = {1: 'SCALAR', 2: 'VEC2', 3: 'VEC3'}

    def add(arr, target, name, is_idx=False):
        while len(blob) % 4: blob.append(0)
        data = np.ascontiguousarray(arr).tobytes()
        views.append(dict(buffer=0, byteOffset=len(blob), byteLength=len(data), target=target)); blob.extend(data)
        a = dict(bufferView=len(views) - 1, componentType=UINT if is_idx else FLOAT, count=int(arr.shape[0]),
                 type='SCALAR' if is_idx or arr.ndim == 1 else TYPES[arr.shape[1]], name=name)
        if name.endswith('POSITION'):
            a['min'] = arr.min(0).astype(float).tolist(); a['max'] = arr.max(0).astype(float).tolist()
        accs.append(a); return len(accs) - 1

    for mi, m in enumerate(meshes):
        attrs = {}
        for k, v in m['attrs'].items():
            v = np.asarray(v, dtype='<f4')
            attrs[k] = add(v, 34962, f"{m['name']}:{k}")
        idx = add(np.asarray(m['indices'], dtype='<u4').reshape(-1), 34963, f"{m['name']}:indices", True)
        gl_meshes.append(dict(name=m['name'], primitives=[dict(attributes=attrs, indices=idx, material=m['material'], mode=4)]))
        nodes.append(dict(name=m['name'], mesh=mi))
    js = dict(asset=dict(version='2.0', generator='czaryz build_assets.py'), scene=0, scenes=[dict(nodes=list(range(len(nodes))))],
              nodes=nodes, meshes=gl_meshes, materials=materials, accessors=accs, bufferViews=views,
              buffers=[dict(byteLength=len(blob))])
    jb = json.dumps(js, separators=(',', ':')).encode()
    jb += b' ' * (-len(jb) % 4)
    while len(blob) % 4: blob.append(0)
    total = 12 + 8 + len(jb) + 8 + len(blob)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A)); f.write(jb)
        f.write(struct.pack('<II', len(blob), 0x004E4942)); f.write(blob)


def read_glb(path):
    """Parse a GLB back: returns {mesh name: {'attrs': {name: ndarray}, 'indices': ndarray, 'material': i}}, json."""
    b = open(path, 'rb').read()
    magic, ver, length = struct.unpack_from('<III', b, 0); assert magic == 0x46546C67 and ver == 2 and length == len(b)
    jl, jt = struct.unpack_from('<II', b, 12); assert jt == 0x4E4F534A
    js = json.loads(b[20:20 + jl]); o = 20 + jl
    bl, bt = struct.unpack_from('<II', b, o); assert bt == 0x004E4942
    bin_ = b[o + 8:o + 8 + bl]
    NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}

    def acc(i):
        a = js['accessors'][i]; v = js['bufferViews'][a['bufferView']]
        dt = '<u4' if a['componentType'] == UINT else '<f4'
        arr = np.frombuffer(bin_, dtype=dt, count=a['count'] * NC[a['type']], offset=v['byteOffset'])
        return arr.reshape(a['count'], NC[a['type']]) if NC[a['type']] > 1 else arr
    out = {}
    for m in js['meshes']:
        p = m['primitives'][0]
        out[m['name']] = dict(attrs={k: acc(i) for k, i in p['attributes'].items()}, indices=acc(p['indices']), material=p['material'])
    return out, js
