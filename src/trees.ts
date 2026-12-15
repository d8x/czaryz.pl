import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Quality } from './quality';
import { wind, mulberry32, noise3, makeLeafTexture } from './gfx';
import { getMaterials, type Materials } from './materials';

// ---------------------------------------------------------------------------------------------
// Geometry helpers. All trees are built in a unit space: x,z in units of crownRadius, y in units of height.
// ---------------------------------------------------------------------------------------------
interface Part { pos: number[]; nor: number[]; col: number[]; idx: number[]; bk?: number[] }   // bk: 1 on trunk / branch vertices (bark texture)
const newPart = (): Part => ({ pos: [], nor: [], col: [], idx: [], bk: [] });

function mergeParts(parts: Part[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [], bk: number[] = [];
  for (const p of parts) {
    const o = pos.length / 3;
    for (let i = 0; i < p.pos.length; i++) { pos.push(p.pos[i]); nor.push(p.nor[i]); col.push(p.col[i]); }
    for (let i = 0; i < p.pos.length / 3; i++) bk.push(p.bk?.[i] ?? 0);
    for (const i of p.idx) idx.push(i + o);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aBark', new THREE.Float32BufferAttribute(bk, 1));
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
  const cone = strip(new THREE.ConeGeometry(1, 0.85, 7, 1, false));
  cone.translate(0, 0.575, 0);
  return mergeParts([toPart(paintFlat(trunk, 0.1, 0.06, 0.03)), toPart(paintFlat(cone, 0.04, 0.16, 0.07))]);
}

// ---- high detail ----
interface Blob { c: [number, number, number]; r: [number, number, number] }

/** Displaced icosphere cluster with per-vertex AO (darker inside the crown / underneath / where blobs overlap). */
function blobCluster(blobs: Blob[], seed: number, base: [number, number, number], detail: number, disp: number, tipTint: [number, number, number]): Part {
  const out = newPart();
  // overall crown extent for the vertical AO gradient
  let ymin = Infinity, ymax = -Infinity, cx = 0, cy = 0, cz = 0;
  for (const b of blobs) { ymin = Math.min(ymin, b.c[1] - b.r[1]); ymax = Math.max(ymax, b.c[1] + b.r[1]); cx += b.c[0]; cy += b.c[1]; cz += b.c[2]; }
  cx /= blobs.length; cy /= blobs.length; cz /= blobs.length;
  const v = new THREE.Vector3(), rad = new THREE.Vector3(), glob = new THREE.Vector3(), nn = new THREE.Vector3();
  blobs.forEach((b, bi) => {
    let ico: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, bi < 2 ? detail : Math.max(detail - 1, 1)); // the two main blobs keep full detail
    ico.deleteAttribute('uv'); ico.deleteAttribute('normal');
    ico = mergeVertices(ico, 1e-4);
    const p = ico.getAttribute('position');
    const o = out.pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      rad.fromBufferAttribute(p, i).normalize();
      const n1 = noise3(rad.x * 2.1 + seed * 7.3 + bi * 3.1, rad.y * 2.1 + bi, rad.z * 2.1 + seed * 1.7);
      const n2 = noise3(rad.x * 5.3 + bi * 9.7, rad.y * 5.3 + seed, rad.z * 5.3);
      const k = 1 + disp * ((n1 - 0.5) * 2 + (n2 - 0.5) * 0.9);
      v.set(b.c[0] + rad.x * b.r[0] * k, b.c[1] + rad.y * b.r[1] * k, b.c[2] + rad.z * b.r[2] * k);
      // soft normal: mix of the blob's own radial direction and the direction away from the crown centre
      glob.set((v.x - cx) / 1, (v.y - cy) / 0.5, (v.z - cz) / 1).normalize();
      nn.copy(rad).multiplyScalar(0.55).addScaledVector(glob, 0.45).normalize();
      // AO: darker toward the crown bottom and wherever other blobs overlap this vertex
      const yy = Math.min(Math.max((v.y - ymin) / Math.max(ymax - ymin, 1e-3), 0), 1);
      let ao = 0.62 + 0.38 * Math.pow(yy, 0.8);
      let occ = 0;
      blobs.forEach((b2, bj) => {
        if (bj === bi) return;
        const d = Math.hypot((v.x - b2.c[0]) / b2.r[0], (v.y - b2.c[1]) / b2.r[1], (v.z - b2.c[2]) / b2.r[2]);
        if (d < 1.15) occ += (1.15 - d) * 0.75;
      });
      ao *= 1 - Math.min(occ, 0.4);
      // sun-facing (upper) side picks up a warmer, yellower green
      const tip = Math.max(0, nn.y) * 0.8 + noise3(v.x * 4, v.y * 4, v.z * 4 + seed) * 0.35;
      out.pos.push(v.x, v.y, v.z);
      out.nor.push(nn.x, nn.y, nn.z);
      out.col.push(
        (base[0] + tipTint[0] * tip) * ao,
        (base[1] + tipTint[1] * tip) * ao,
        (base[2] + tipTint[2] * tip) * ao);
    }
    const ix = ico.index!;
    for (let i = 0; i < ix.count; i++) out.idx.push(ix.getX(i) + o);
  });
  return out;
}

/** Tapered trunk/branch tube from a to b. */
function tube(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, col: [number, number, number], sides = 5, darkBase = 0.65): Part {
  const out = newPart();
  const dir = b.clone().sub(a);
  const len = dir.length();
  dir.normalize();
  const side = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const t1 = new THREE.Vector3().crossVectors(dir, side).normalize();
  const t2 = new THREE.Vector3().crossVectors(dir, t1).normalize();
  for (let ring = 0; ring < 2; ring++) {
    const c = ring === 0 ? a : b, rr = ring === 0 ? ra : rb;
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * Math.PI * 2;
      const n = t1.clone().multiplyScalar(Math.cos(ang)).addScaledVector(t2, Math.sin(ang));
      out.pos.push(c.x + n.x * rr, c.y + n.y * rr, c.z + n.z * rr);
      out.nor.push(n.x, n.y, n.z); out.bk!.push(1);
      const k = ring === 0 ? darkBase : 1;
      out.col.push(col[0] * k, col[1] * k, col[2] * k);
    }
  }
  for (let s = 0; s < sides; s++) {
    const s2 = (s + 1) % sides;
    out.idx.push(s, s2, sides + s, s2, sides + s2, sides + s);
  }
  void len;
  return out;
}

function highDeciduous(nBlobs: number, seed: number): THREE.BufferGeometry {
  const rnd = mulberry32(seed * 977 + 13);
  const blobs: Blob[] = [];
  // Crown occupies y in [~0.33, ~0.97] of the tree height (unit y), x/z in [-1, 1] crown radii. Blobs are spread in a
  // 3D cluster (lower ring, mid ring, upper ring, top) so the crown reads round, not like a flat umbrella.
  blobs.push({ c: [0, 0.66, 0], r: [0.58, 0.26, 0.58] });
  blobs.push({ c: [0, 0.82, 0], r: [0.44, 0.17, 0.44] });
  const n = Math.max(nBlobs, 4) + 1;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rnd() * 0.8;
    const layer = i % 3;                                  // 0 low, 1 mid, 2 high
    const d = (layer === 1 ? 0.5 : 0.42) + rnd() * 0.18;
    const cy = [0.47, 0.64, 0.78][layer] + (rnd() - 0.5) * 0.06;
    const s = [0.45, 0.5, 0.4][layer] + rnd() * 0.12;
    blobs.push({ c: [Math.cos(a) * d, cy, Math.sin(a) * d], r: [s, 0.19 + rnd() * 0.05, s] });
  }
  const crown = blobCluster(blobs, seed, [0.16, 0.34, 0.07], 2, 0.2, [0.12, 0.17, 0.02]);
  const bark: [number, number, number] = [0.2, 0.15, 0.11];
  const parts: Part[] = [crown];
  parts.push(tube(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0.02, 0.5, 0.01), 0.05, 0.028, bark, 6, 0.55));
  for (let i = 0; i < 3; i++) {
    const a = rnd() * 6.28;
    parts.push(tube(new THREE.Vector3(0.02, 0.4, 0.01), new THREE.Vector3(Math.cos(a) * 0.35, 0.62, Math.sin(a) * 0.35), 0.018, 0.008, bark, 4, 0.8));
  }
  return mergeParts(parts);
}

/** Spruce: layered drooping cones with scalloped skirts, dark bluish green, trunk visible underneath. */
function highSpruce(seed: number): THREE.BufferGeometry {
  const rnd = mulberry32(seed * 311 + 5);
  const out = newPart();
  const tiers = 7, sides = 11;
  const y0 = 0.17;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);                       // 0 bottom .. 1 top
    const yb = y0 + f * f * 0.1 + f * 0.55;          // tier base height
    const yt = Math.min(yb + 0.3 - f * 0.1, 1.0);    // tier tip
    const rr = (1 - f * 0.88) * (0.95 + rnd() * 0.1);
    const rot = rnd() * 6.28;
    const o = out.pos.length / 3;
    // apex
    out.pos.push(0, yt, 0); out.nor.push(0, 1, 0);
    const tipL = 0.1 + 0.1 * f;
    out.col.push(0.05 + tipL * 0.2, 0.17 + tipL * 0.4, 0.13 + tipL * 0.15);
    for (const ring of [0, 1]) {
      for (let s = 0; s < sides; s++) {
        const a = rot + (s / sides) * Math.PI * 2;
        // outer ring: scalloped (every other branch droops lower), noisy radius
        const rn = 0.85 + 0.3 * noise3(Math.cos(a) * 2 + t * 5, Math.sin(a) * 2, seed);
        const scallop = ring === 1 ? (s % 2 === 0 ? -0.045 : 0.0) * (1 - f * 0.4) : 0;
        const rk = ring === 0 ? 0.5 * rr * 0.98 : rr * rn;
        const yy = ring === 0 ? yb + (yt - yb) * 0.42 : yb + scallop - 0.03;
        out.pos.push(Math.cos(a) * rk, yy, Math.sin(a) * rk);
        const nl = ring === 0 ? 0.6 : 0.82;
        const nx = Math.cos(a) * nl, nz = Math.sin(a) * nl, ny = Math.sqrt(Math.max(1 - nl * nl, 0.05));
        out.nor.push(nx, ny, nz);
        // AO: inner ring dark, lower tiers darker, outer tips lighter
        const ao = (ring === 0 ? 0.45 : 0.85 + 0.25 * (s % 2)) * (0.62 + 0.38 * f);
        out.col.push(0.045 * ao * 1.5, 0.15 * ao * 1.4, 0.115 * ao * 1.3);
      }
    }
    // faces: apex-ring0, ring0-ring1; skirt underside is covered by the ring below / back faces (material is double sided)
    for (let s = 0; s < sides; s++) {
      const s2 = (s + 1) % sides;
      const r0a = o + 1 + s, r0b = o + 1 + s2, r1a = o + 1 + sides + s, r1b = o + 1 + sides + s2;
      out.idx.push(o, r0b, r0a);
      out.idx.push(r0a, r0b, r1b, r0a, r1b, r1a);
    }
    // dark underside disc so the tier reads dark from below
    const c = out.pos.length / 3;
    out.pos.push(0, yb - 0.01, 0); out.nor.push(0, -1, 0); out.col.push(0.012, 0.035, 0.03);
    for (let s = 0; s < sides; s++) {
      const s2 = (s + 1) % sides;
      out.idx.push(c, o + 1 + sides + s, o + 1 + sides + s2);
    }
  }
  const bark: [number, number, number] = [0.12, 0.075, 0.05];
  const parts: Part[] = [out, tube(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, 0.75, 0), 0.075, 0.02, bark, 6, 0.6)];
  return mergeParts(parts);
}

/** Forest pine: tall trunk, fuller oval crown in the upper ~half, blobs spread vertically. */
function highPine(seed: number): THREE.BufferGeometry {
  const rnd = mulberry32(seed * 131 + 7);
  const blobs: Blob[] = [{ c: [0, 0.82, 0], r: [0.5, 0.17, 0.5] }, { c: [0, 0.94, 0], r: [0.3, 0.1, 0.3] }];
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rnd() * 0.8;
    const layer = i % 3;
    const d = 0.3 + rnd() * 0.25 - layer * 0.04;
    const cy = [0.58, 0.7, 0.82][layer] + (rnd() - 0.5) * 0.05;
    const s = 0.42 + rnd() * 0.14 - layer * 0.04;
    blobs.push({ c: [Math.cos(a) * d, cy, Math.sin(a) * d], r: [s, 0.12 + rnd() * 0.04, s] });
  }
  const crown = blobCluster(blobs, seed + 50, [0.16, 0.31, 0.12], 2, 0.26, [0.07, 0.1, 0.02]);
  const bark: [number, number, number] = [0.22, 0.12, 0.07];
  const parts: Part[] = [crown, tube(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0.015, 0.85, 0.01), 0.06, 0.022, bark, 6, 0.55)];
  for (let i = 0; i < 3; i++) {
    const a = rnd() * 6.28;
    parts.push(tube(new THREE.Vector3(0.01, 0.52 + i * 0.06, 0), new THREE.Vector3(Math.cos(a) * 0.3, 0.64 + i * 0.07, Math.sin(a) * 0.3), 0.016, 0.007, bark, 4, 0.8));
  }
  return mergeParts(parts);
}

// ---------------------------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------------------------
function makeMaterial(tex: THREE.Texture | null, sway: boolean, needle: boolean, doubleSide: boolean, mats: Materials | null = null): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: doubleSide ? THREE.DoubleSide : THREE.FrontSide });
  if (!tex) return mat;
  const photo = !!mats?.leaves;   // real leaf / needle clump textures + bark photo
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tLeaf = { value: tex };
    sh.uniforms.uWind = wind;
    if (photo) sh.uniforms.tBark = { value: mats!.bark.a };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWind; varying vec3 vLP; varying vec3 vON; attribute float aBark; varying float vBark;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBark = aBark;
        vLP = (instanceMatrix * vec4(transformed, 1.0)).xyz - instanceMatrix[3].xyz;
        vON = normal;
        ${sway ? `
        float wy = max(transformed.y - 0.25, 0.0);
        float ph = instanceMatrix[3].x * 0.23 + instanceMatrix[3].z * 0.31;
        float gust = 0.6 + 0.4 * sin(uWind * 0.37 + ph * 0.5);
        float sw = sin(uWind * 1.7 + ph) * 0.03 + sin(uWind * 2.9 + ph * 1.7 + position.y * 5.0) * 0.012;
        transformed.x += sw * wy * wy * 2.2 * gust;
        transformed.z += sin(uWind * 1.3 + ph * 0.7) * 0.02 * wy * wy * 2.2 * gust;
        transformed.xz += (${needle ? '0.0' : '0.014'}) * sin(uWind * 4.0 + position.yzx * 9.0 + ph).xy * wy;
        ` : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tLeaf; varying vec3 vLP; varying vec3 vON; varying float vBark;
        ${photo ? 'uniform highp sampler2DArray tBark;' : ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec3 wn = pow(abs(vON), vec3(4.0)); wn /= (wn.x + wn.y + wn.z);
          float sc = ${needle ? '0.7' : '0.4'};
          vec4 lt = texture2D(tLeaf, vLP.zy * sc) * wn.x + texture2D(tLeaf, vLP.xz * sc) * wn.y + texture2D(tLeaf, vLP.xy * sc) * wn.z;
          ${photo ? `if (vBark < 0.5 && lt.a < ${needle ? '0.4' : '0.45'}) discard;
          diffuseColor.rgb *= vBark > 0.5 ? vec3(1.0) : lt.rgb * ${needle ? '2.6' : '2.8'};`
            : `${needle ? '' : 'if (lt.a < 0.28) discard;'}
          diffuseColor.rgb *= ${needle ? '0.55 + lt.r * 0.9' : 'lt.rgb * 1.35'};`}
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${photo ? `if (vBark > 0.5) {
          vec3 bw = pow(abs(vON), vec3(4.0)); bw /= (bw.x + bw.z + 1e-3);
          vec3 bk = texture(tBark, vec3(vLP.zy / 1.2, ${needle ? '1.0' : '0.0'})).rgb * bw.x + texture(tBark, vec3(vLP.xy / 1.2, ${needle ? '1.0' : '0.0'})).rgb * bw.z;
          diffuseColor.rgb = bk * 0.7;
        }` : ''}`);
  };
  mat.customProgramCacheKey = () => `tree-${sway ? 's' : 'n'}-${needle ? 'n' : 'l'}${photo ? '-p' : ''}`;
  return mat;
}

/** Number of floats per record in trees.bin (meta.trees.stride, default 5). */
export function treeStride(meta: unknown): number {
  const s = (meta as { trees?: { stride?: number } } | undefined)?.trees?.stride;
  return s === 6 ? 6 : 5;
}

interface Chunk { cx: number; cz: number; rad: number; high: THREE.InstancedMesh[]; low: THREE.InstancedMesh[] }

/**
 * trees.bin: x, y, z, height, crownRadius[, kind] (float32). Chunked InstancedMeshes; per chunk a detailed and a cheap
 * variant, switched by distance. `group.userData.gfxUpdate(camPos)` handles distance culling / LOD / wind clock.
 */
export function buildTrees(data: Float32Array, meta: unknown, q: Quality): THREE.Group {
  const stride = treeStride(meta);
  const group = new THREE.Group();
  const CH = 150;
  const chunks = new Map<string, number[]>();
  const n = Math.floor(data.length / stride);
  for (let i = 0; i < n; i++) {
    const key = Math.floor(data[i * stride] / CH) + ',' + Math.floor(data[i * stride + 2] / CH);
    let l = chunks.get(key);
    if (!l) chunks.set(key, (l = []));
    l.push(i);
  }
  const hiQ = q.treeDetail === 'high';
  const mats = hiQ ? getMaterials() : null;
  const sway = hiQ && q.level !== 'low';
  const gLowDec = lowDeciduous(), gLowCon = lowConifer();
  const matLow = makeMaterial(null, false, false, false);
  let hi: { dec: THREE.BufferGeometry[]; spruce: THREE.BufferGeometry[]; pine: THREE.BufferGeometry[]; mLeaf: THREE.Material; mNeedle: THREE.Material } | null = null;
  if (hiQ) {
    const nb = q.level === 'high' ? 5 : 4;
    hi = {
      dec: [0, 1, 2].map((s) => highDeciduous(nb, s + 1)),
      spruce: [0, 1].map((s) => highSpruce(s + 1)),
      pine: [0, 1].map((s) => highPine(s + 1)),
      mLeaf: makeMaterial(mats?.leaves ?? makeLeafTexture(false), sway, false, true, mats),
      mNeedle: makeMaterial(mats?.needles ?? makeLeafTexture(true), sway, true, true, mats),
    };
  }
  const m4 = new THREE.Matrix4(), qt = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  const list: Chunk[] = [];
  const hashAt = (i: number, a: number, b: number, c: number) =>
    Math.abs(Math.sin(data[i * stride] * a + data[i * stride + 2] * b) * c) % 1;

  for (const ids of chunks.values()) {
    // classify
    type Cls = 'dec' | 'spruce' | 'pine';
    const by: Record<Cls, number[]> = { dec: [], spruce: [], pine: [] };
    let sx = 0, sz = 0;
    for (const i of ids) {
      const h = data[i * stride + 3], r = data[i * stride + 4];
      const hash = hashAt(i, 12.9898, 78.233, 43758.5453);
      let conifer: boolean;
      if (stride === 6) conifer = data[i * stride + 5] === 1;
      else conifer = h / Math.max(r, 0.5) > 3.6 || hash < 0.2;
      let cls: Cls = 'dec';
      if (conifer) cls = (h > 13 && h / Math.max(r, 0.5) > 3.3) || h / Math.max(r, 0.5) > 5 ? 'pine' : 'spruce';
      by[cls].push(i);
      sx += data[i * stride]; sz += data[i * stride + 2];
    }
    const ch: Chunk = { cx: sx / ids.length, cz: sz / ids.length, rad: 0, high: [], low: [] };
    for (const i of ids) ch.rad = Math.max(ch.rad, Math.hypot(data[i * stride] - ch.cx, data[i * stride + 2] - ch.cz));

    const build = (geo: THREE.BufferGeometry, mat: THREE.Material, sel: number[], conifer: boolean, tall: boolean) => {
      const im = new THREE.InstancedMesh(geo, mat, sel.length);
      sel.forEach((i, k) => {
        const hash = hashAt(i, 4.1, 7.7, 9341.7);
        p.set(data[i * stride], data[i * stride + 1] - 0.1, data[i * stride + 2]);
        qt.setFromAxisAngle(up, hash * 6.283);
        const h = Math.max(data[i * stride + 3], 2);
        // keep crowns compact: deciduous width <= ~1.3x crown height (crown ~0.64 h), conifer width <= 0.45 h
        const rMax = conifer ? 0.225 * h : 0.42 * h;
        // deciduous crowns: width at least ~0.5 x crown height (crown ~0.64 h), no tall narrow poplars
        const rMin = conifer ? 0.6 : Math.min(0.2 * h, rMax);
        const r = Math.min(Math.max(data[i * stride + 4], 0.6, rMin), Math.max(rMax, 0.6));
        s.set(r, h, r);
        m4.compose(p, qt, s);
        im.setMatrixAt(k, m4);
        const v = 0.8 + hash * 0.4;
        if (conifer) col.setRGB(v, v * (0.95 + hash * 0.1), v * (0.95 + hash * 0.25));
        else col.setRGB(v * (0.85 + hash * 0.5), v * (0.95 + hash * 0.25), v * (0.8 + hash * 0.3));
        void tall;
        im.setColorAt(k, col);
      });
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.castShadow = true;
      im.receiveShadow = false;
      im.visible = false;
      group.add(im);
      return im;
    };
    const variants = (arr: THREE.BufferGeometry[], sel: number[]) => {
      const sub: number[][] = arr.map(() => []);
      sel.forEach((i) => sub[Math.floor(hashAt(i, 3.3, 5.1, 7919.3) * arr.length) % arr.length].push(i));
      return sub;
    };
    // low / far variant
    if (by.dec.length) ch.low.push(build(gLowDec, matLow, by.dec, false, false));
    const lowCon = by.spruce.concat(by.pine);
    if (lowCon.length) ch.low.push(build(gLowCon, matLow, lowCon, true, false));
    if (hi) {
      variants(hi.dec, by.dec).forEach((sel, k) => { if (sel.length) ch.high.push(build(hi!.dec[k], hi!.mLeaf, sel, false, false)); });
      variants(hi.spruce, by.spruce).forEach((sel, k) => { if (sel.length) ch.high.push(build(hi!.spruce[k], hi!.mNeedle, sel, true, false)); });
      variants(hi.pine, by.pine).forEach((sel, k) => { if (sel.length) ch.high.push(build(hi!.pine[k], hi!.mNeedle, sel, true, true)); });
    }
    list.push(ch);
  }

  const lodDist = q.level === 'high' ? 320 : 220;
  group.userData.gfxUpdate = (c: THREE.Vector3) => {
    for (const ch of list) {
      const d = Math.hypot(ch.cx - c.x, ch.cz - c.z);
      const vis = d - ch.rad < q.treeDrawDistance;
      const useHigh = hi !== null && d - ch.rad < lodDist;
      for (const m of ch.high) m.visible = vis && useHigh;
      for (const m of ch.low) m.visible = vis && !useHigh;
    }
  };
  group.userData.gfxUpdate(new THREE.Vector3(0, 0, 0));
  return group;
}
