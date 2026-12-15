import type { Quality } from './quality';
import * as THREE from 'three';

function paint(g: THREE.BufferGeometry, r: number, gr: number, b: number) {
  const n = g.getAttribute('position').count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = gr; c[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function strip(g: THREE.BufferGeometry) {
  g = g.index ? g.toNonIndexed() : g;
  g.deleteAttribute('uv');
  return g;
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    let len = 0;
    for (const p of parts) len += p.getAttribute(name).array.length;
    const arr = new Float32Array(len);
    let o = 0;
    for (const p of parts) { const a = p.getAttribute(name).array as Float32Array; arr.set(a, o); o += a.length; }
    out.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  }
  return out;
}

// Unit tree: x,z in units of crownRadius, y in units of height.
function deciduousGeometry() {
  const trunk = strip(new THREE.CylinderGeometry(0.07, 0.1, 0.5, 5, 1, true));
  trunk.translate(0, 0.25, 0);
  const crown = strip(new THREE.IcosahedronGeometry(1, 1));
  crown.scale(1, 0.36, 1);
  crown.translate(0, 0.66, 0);
  return merge([paint(trunk, 0.1, 0.06, 0.03), paint(crown, 0.09, 0.25, 0.05)]);
}
function coniferGeometry() {
  const trunk = strip(new THREE.CylinderGeometry(0.05, 0.08, 0.3, 5, 1, true));
  trunk.translate(0, 0.15, 0);
  const cone = strip(new THREE.ConeGeometry(1, 0.85, 7, 1, false));
  cone.translate(0, 0.575, 0);
  return merge([paint(trunk, 0.1, 0.06, 0.03), paint(cone, 0.04, 0.16, 0.07)]);
}

/** trees.bin: x, y, z, height, crownRadius (float32 each). Chunked InstancedMeshes (frustum culled per chunk). */
export function buildTrees(data: Float32Array, _q?: Quality): THREE.Group {
  const group = new THREE.Group();
  const CH = 100;
  const chunks = new Map<string, number[]>();
  const n = Math.floor(data.length / 5);
  for (let i = 0; i < n; i++) {
    const key = Math.floor(data[i * 5] / CH) + ',' + Math.floor(data[i * 5 + 2] / CH);
    let l = chunks.get(key);
    if (!l) chunks.set(key, (l = []));
    l.push(i);
  }
  const gDec = deciduousGeometry(), gCon = coniferGeometry();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  for (const list of chunks.values()) {
    const dec: number[] = [], con: number[] = [];
    for (const i of list) {
      const h = data[i * 5 + 3], r = data[i * 5 + 4];
      // taller, narrow crowns -> conifer; deterministic
      const hash = Math.abs(Math.sin(data[i * 5] * 12.9898 + data[i * 5 + 2] * 78.233) * 43758.5453) % 1;
      (h / Math.max(r, 0.5) > 3.6 || hash < 0.2 ? con : dec).push(i);
    }
    for (const [geo, ids, conifer] of [[gDec, dec, false], [gCon, con, true]] as const) {
      if (!ids.length) continue;
      const im = new THREE.InstancedMesh(geo, mat, ids.length);
      ids.forEach((i, k) => {
        const hash = Math.abs(Math.sin(data[i * 5] * 4.1 + data[i * 5 + 2] * 7.7) * 9341.7) % 1;
        p.set(data[i * 5], data[i * 5 + 1] - 0.1, data[i * 5 + 2]);
        q.setFromAxisAngle(up, hash * 6.283);
        const r = Math.max(data[i * 5 + 4], 0.6), h = Math.max(data[i * 5 + 3], 2);
        s.set(r, h, r);
        m4.compose(p, q, s);
        im.setMatrixAt(k, m4);
        const v = 0.8 + hash * 0.4;
        col.setRGB(v * (conifer ? 1 : 0.8 + hash * 0.6), v, v * (0.8 + hash * 0.3));
        im.setColorAt(k, col);
      });
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.castShadow = true;
      im.receiveShadow = false;
      group.add(im);
    }
  }
  return group;
}
