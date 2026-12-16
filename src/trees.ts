import * as THREE from 'three';
import type { Quality } from './quality';
import { getMaterials } from './materials';
import { makeFoliageMaterial, makeFoliageDepthMaterial } from './foliage';
import { SPECS, genBroadleaf, genSpruce } from './treegen';

interface Part { pos: number[]; nor: number[]; col: number[]; idx: number[] }
function mergeParts(parts: Part[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  for (const p of parts) {
    const o = pos.length / 3;
    for (let i = 0; i < p.pos.length; i++) { pos.push(p.pos[i]); nor.push(p.nor[i]); col.push(p.col[i]); }
    for (const i of p.idx) idx.push(i + o);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}
function paintFlat(g: THREE.BufferGeometry, r: number, gr: number, b: number) {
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
function toPart(g: THREE.BufferGeometry): Part {
  const idx: number[] = [];
  if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i));
  else for (let i = 0; i < g.getAttribute('position').count; i++) idx.push(i);
  return {
    pos: Array.from(g.getAttribute('position').array), nor: Array.from(g.getAttribute('normal').array),
    col: Array.from(g.getAttribute('color').array), idx,
  };
}

// ---- low detail (phones / far LOD): the original cheap shapes ----
function lowDeciduous() {
  const trunk = strip(new THREE.CylinderGeometry(0.07, 0.1, 0.5, 5, 1, true));
  trunk.translate(0, 0.25, 0);
  const crown = strip(new THREE.IcosahedronGeometry(1, 1));
  crown.scale(1, 0.32, 1);
  crown.translate(0, 0.66, 0);
  return mergeParts([toPart(paintFlat(trunk, 0.1, 0.06, 0.03)), toPart(paintFlat(crown, 0.14, 0.32, 0.07))]);
}
function lowConifer() {
  const trunk = strip(new THREE.CylinderGeometry(0.05, 0.08, 0.3, 5, 1, true));
  trunk.translate(0, 0.15, 0);
  const parts = [toPart(paintFlat(trunk, 0.1, 0.06, 0.03))];
  // three stacked, overlapping tiers (open cones, 6 sides) in a lighter natural green
  const tiers: [number, number, number, number, number, number][] = [[1.0, 0.42, 0.2, 0.08, 0.2, 0.09], [0.78, 0.4, 0.45, 0.09, 0.23, 0.095], [0.52, 0.38, 0.68, 0.1, 0.26, 0.1]];
  for (const [r, h, y, cr, cg, cb] of tiers) {
    const cone = strip(new THREE.ConeGeometry(r, h, 6, 1, true));
    cone.translate(0, y + h / 2, 0);
    parts.push(toPart(paintFlat(cone, cr, cg, cb)));
  }
  return mergeParts(parts);
}

/** Number of floats per record in trees.bin (meta.trees.stride, default 5). */
export function treeStride(meta: unknown): number {
  const s = (meta as { trees?: { stride?: number } } | undefined)?.trees?.stride;
  return s === 6 ? 6 : 5;
}

interface Bucket { mesh: THREE.InstancedMesh; ids: number[]; n: number }

/**
 * trees.bin: x, y, z, height, crownRadius[, kind] (float32). Per-instance LOD buckets (variant x LOD), refilled when the camera moves:
 * LOD0 leaf-card trees with branches (cast shadows), LOD1/2 sparser, bigger cards, LOD3 the cheap blobs / cones. Instances outside
 * the view frustum are dropped (except LOD0, which stays complete for shadows). `group.userData.gfxUpdate(camPos, camera)`.
 */
export function buildTrees(data: Float32Array, meta: unknown, q: Quality): THREE.Group {
  const stride = treeStride(meta);
  const group = new THREE.Group();
  const n = Math.floor(data.length / stride);
  const mats = q.treeDetail === 'high' ? getMaterials() : null;
  const fol = mats?.foliage ?? null;
  const hi = !!fol;

  // ---- per-tree constants ----
  const hashAt = (i: number, a: number, b: number, c: number) => Math.abs(Math.sin(data[i * stride] * a + data[i * stride + 2] * b) * c) % 1;
  const NV = 12;                                    // 4 broadleaf species x 2, spruce x 2, pine x 2
  const variant = new Uint8Array(n), conif = new Uint8Array(n);
  const M = new Float32Array(n * 16), C = new Float32Array(n * 3), rad = new Float32Array(n), cyArr = new Float32Array(n);
  const m4 = new THREE.Matrix4(), qt = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const h0 = data[i * stride + 3], r0 = data[i * stride + 4];
    let conifer: boolean;
    if (stride === 6) conifer = data[i * stride + 5] === 1;
    else conifer = h0 / Math.max(r0, 0.5) > 3.6 || hashAt(i, 12.9898, 78.233, 43758.5453) < 0.2;
    const hash = hashAt(i, 4.1, 7.7, 9341.7), u = hashAt(i, 3.3, 5.1, 7919.3), u2 = hashAt(i, 8.7, 2.9, 3571.1);
    const h = Math.max(h0, 2);
    let v: number;
    if (conifer) {
      const pine = (h0 > 13 && h0 / Math.max(r0, 0.5) > 3.3) || h0 / Math.max(r0, 0.5) > 5;
      v = (pine ? 10 : 8) + (u2 < 0.5 ? 0 : 1);
    } else {
      const sp = h < 7 ? (u < 0.55 ? 3 : u < 0.8 ? 0 : 1) : u < 0.3 ? 0 : u < 0.5 ? 1 : u < 0.88 ? 2 : 3;
      v = sp * 2 + (u2 < 0.5 ? 0 : 1);
    }
    variant[i] = v; conif[i] = conifer ? 1 : 0;
    p.set(data[i * stride], data[i * stride + 1] - 0.1, data[i * stride + 2]);
    qt.setFromAxisAngle(up, hash * 6.283);
    const rMax = conifer ? 0.225 * h : 0.42 * h, rMin = conifer ? 0.6 : Math.min(0.2 * h, rMax);
    const r = Math.min(Math.max(r0, 0.6, rMin), Math.max(rMax, 0.6));
    s.set(r, h, r);
    m4.compose(p, qt, s); m4.toArray(M, i * 16);
    const vv = 0.8 + hash * 0.4;
    if (hi) { const k = 0.88 + u * 0.24; col.setRGB(k * (0.94 + hash * 0.12), k, k * (0.9 + u2 * 0.16)); }
    else if (conifer) col.setRGB(vv, vv * (0.95 + hash * 0.1), vv * (0.95 + hash * 0.25));
    else col.setRGB(vv * (0.85 + hash * 0.5), vv * (0.95 + hash * 0.25), vv * (0.8 + hash * 0.3));
    col.toArray(C, i * 3);
    rad[i] = Math.max(0.62 * h, 1.3 * r); cyArr[i] = p.y + 0.5 * h;
  }

  // ---- geometries / materials ----
  const matLow = new THREE.MeshLambertMaterial({ vertexColors: true });
  const gLow = [lowDeciduous(), lowConifer()];
  const buckets: Bucket[][] = [[], [], [], []];       // [lod][variant]
  const make = (geo: THREE.BufferGeometry, mat: THREE.Material, ids: number[], shadow: boolean, depth?: THREE.Material) => {
    const im = new THREE.InstancedMesh(geo, mat, Math.max(ids.length, 1));
    im.count = 0; im.visible = false; im.frustumCulled = false;
    im.castShadow = shadow; im.receiveShadow = false;
    im.userData.noAO = true;
    if (depth) im.customDepthMaterial = depth;
    const ic = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(ids.length, 1) * 3), 3);
    ic.setUsage(THREE.DynamicDrawUsage); im.instanceColor = ic;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(im);
    return { mesh: im, ids, n: 0 } as Bucket;
  };
  const byVar: number[][] = Array.from({ length: NV }, () => []);
  for (let i = 0; i < n; i++) byVar[variant[i]].push(i);
  const lowIds = [0, 1].map((k) => { const l: number[] = []; for (let i = 0; i < n; i++) if (conif[i] === k) l.push(i); return l; });
  if (hi) {
    const o = { tex: fol!, bark: mats!.bark.a, sway: true };
    const mat = makeFoliageMaterial(o), depth = makeFoliageDepthMaterial(o);
    const names = ['lime', 'birch', 'oak', 'fruit'];
    for (let L = 0; L < 3; L++) {
      for (let v = 0; v < NV; v++) {
        if (!byVar[v].length) { buckets[L].push({ mesh: null as unknown as THREE.InstancedMesh, ids: [], n: 0 }); continue; }
        const geo = v < 8 ? genBroadleaf(SPECS[names[v >> 1]], v & 1, L as 0 | 1 | 2, q.level === 'high' ? 1 : 0.8)
          : v < 10 ? genSpruce(v & 1, L as 0 | 1 | 2) : genBroadleaf(SPECS.pine, v & 1, L as 0 | 1 | 2);
        buckets[L].push(make(geo, mat, byVar[v], L < 2, depth));
      }
    }
  }
  for (let k = 0; k < 2; k++) buckets[3].push(make(gLow[k], matLow, lowIds[k], !hi && q.shadows));

  // ---- per-frame instance selection ----
  const lodDist = q.level === 'high' ? [75, 210, 480] : [48, 140, 320];
  const drawDist = q.treeDrawDistance;
  const frustum = new THREE.Frustum(), pm = new THREE.Matrix4(), sph = new THREE.Sphere();
  const camKey = new Float32Array(7);
  const active: Bucket[] = buckets.flat().filter((b) => b.mesh);
  group.userData.gfxUpdate = (c: THREE.Vector3, cam?: THREE.Camera) => {
    if (cam) {
      cam.updateMatrixWorld();
      const e = cam.matrixWorld.elements;
      const k = [c.x, c.y, c.z, e[8], e[9], e[10], 0];
      if (k.every((v, j) => Math.abs(v - camKey[j]) < (j < 3 ? 0.4 : 0.004))) return;
      camKey.set(k);
      frustum.setFromProjectionMatrix(pm.multiplyMatrices((cam as THREE.PerspectiveCamera).projectionMatrix, cam.matrixWorldInverse));
    }
    for (const b of active) b.n = 0;
    for (let i = 0; i < n; i++) {
      const dx = data[i * stride] - c.x, dz = data[i * stride + 2] - c.z, d = Math.hypot(dx, dz);
      if (d - rad[i] > drawDist) continue;
      const L = !hi ? 3 : d < lodDist[0] ? 0 : d < lodDist[1] ? 1 : d < lodDist[2] ? 2 : 3;
      if (L > 0 || !hi) {
        if (cam) { sph.center.set(data[i * stride], cyArr[i], data[i * stride + 2]); sph.radius = rad[i]; if (!frustum.intersectsSphere(sph)) continue; }
      }
      const b = L === 3 ? buckets[3][conif[i]] : buckets[L][variant[i]];
      const mi = b.mesh.instanceMatrix.array as Float32Array, ci = b.mesh.instanceColor!.array as Float32Array;
      for (let j = 0; j < 16; j++) mi[b.n * 16 + j] = M[i * 16 + j];
      ci[b.n * 3] = C[i * 3]; ci[b.n * 3 + 1] = C[i * 3 + 1]; ci[b.n * 3 + 2] = C[i * 3 + 2];
      b.n++;
    }
    for (const b of active) {
      const m = b.mesh;
      m.count = b.n; m.visible = b.n > 0;
      if (b.n > 0) {
        m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, b.n * 16); m.instanceMatrix.needsUpdate = true;
        m.instanceColor!.clearUpdateRanges(); m.instanceColor!.addUpdateRange(0, b.n * 3); m.instanceColor!.needsUpdate = true;
      }
    }
  };
  group.userData.gfxUpdate(new THREE.Vector3(0, 0, 0));
  return group;
}
