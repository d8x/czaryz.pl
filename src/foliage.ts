import * as THREE from 'three';
import { wind } from './gfx';

// Shared foliage machinery: a geometry builder for alpha-tested leaf cards + bark limbs, and the Lambert-based material that
// draws them (crown-shaped normals, sun translucency, mip-aware alpha test, depth material for shadows).
// Atlas cells (public/textures/1k/foliage.webp, 4x2, see scripts/process-foliage.py).
export const CELL = { broad: 0, light: 1, spruce: 2, pine: 3, thuja: 4, grass: 5, flower: 6, small: 7 } as const;
export const SUN_DIR = new THREE.Vector3().setFromSphericalCoords(1, (90 - 47) * Math.PI / 180, 67 * Math.PI / 180); // as in env.ts

const V3 = THREE.Vector3;
export type RGB = [number, number, number];

/** Kind attribute: 0 = leaf card, 1 = bark (deciduous layer), 2 = bark (conifer layer). */
export class FolBuilder {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; off: number[] = []; kind: number[] = []; idx: number[] = [];
  private push(p: ArrayLike<number>, n: ArrayLike<number>, c: RGB, u: number, v: number, o: ArrayLike<number>, k: number) {
    this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); this.col.push(c[0], c[1], c[2]);
    this.uv.push(u, v); this.off.push(o[0], o[1], o[2]); this.kind.push(k);
  }
  private cellUV(cell: number, cu: number, cv: number): [number, number] {
    const e = 0.004, col = cell & 3, row = cell >> 2;
    return [(col + e + cu * (1 - 2 * e)) / 4, 0.5 * (1 - row) + 0.5 * (e + cv * (1 - 2 * e))];
  }
  /** Leaf card whose corner offsets are in metres (scaled per instance in the shader); pv = pivot along v (0 = base). */
  card(p: THREE.Vector3, uAx: THREE.Vector3, vAx: THREE.Vector3, w: number, h: number, pv: number, cell: number, n: THREE.Vector3, c: RGB) {
    const o = this.pos.length / 3;
    for (const cv of [0, 1]) for (const cu of [0, 1]) {
      const k = 0.78 + 0.22 * cv, [u, v] = this.cellUV(cell, cu, cv);
      this.push([p.x, p.y, p.z], [n.x, n.y, n.z], [c[0] * k, c[1] * k, c[2] * k], u, v,
        [uAx.x * (cu - 0.5) * w + vAx.x * (cv - pv) * h, uAx.y * (cu - 0.5) * w + vAx.y * (cv - pv) * h, uAx.z * (cu - 0.5) * w + vAx.z * (cv - pv) * h], 0);
    }
    this.idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
  }
  /** Plain (unit-space) quad, corners bl, br, tl, tr. */
  quad(bl: THREE.Vector3, br: THREE.Vector3, tl: THREE.Vector3, tr: THREE.Vector3, cell: number, n: THREE.Vector3, c: RGB) {
    const o = this.pos.length / 3;
    [[bl, 0, 0], [br, 1, 0], [tl, 0, 1], [tr, 1, 1]].forEach(([p, cu, cv]) => {
      const q = p as THREE.Vector3, k = 0.72 + 0.28 * (cv as number), [u, v] = this.cellUV(cell, cu as number, cv as number);
      this.push([q.x, q.y, q.z], [n.x, n.y, n.z], [c[0] * k, c[1] * k, c[2] * k], u, v, [0, 0, 0], 0);
    });
    this.idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
  }
  /** Tapered bark limb through the given points (unit space). */
  limb(pts: THREE.Vector3[], r0: number, r1: number, c: RGB, sides: number, layer: 0 | 1, flare = 1) {
    const o = this.pos.length / 3, N = pts.length;
    const d = new V3(), t1 = new V3(), t2 = new V3(), n = new V3();
    for (let i = 0; i < N; i++) {
      d.copy(pts[Math.min(i + 1, N - 1)]).sub(pts[Math.max(i - 1, 0)]).normalize();
      const helper = Math.abs(d.y) > 0.9 ? new V3(1, 0, 0) : new V3(0, 1, 0);
      t1.crossVectors(d, helper).normalize(); t2.crossVectors(d, t1).normalize();
      const f = i / Math.max(N - 1, 1), rr = (r0 + (r1 - r0) * f) * (i === 0 ? flare : 1), k = 0.6 + 0.4 * f;
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        n.copy(t1).multiplyScalar(Math.cos(a)).addScaledVector(t2, Math.sin(a));
        this.push([pts[i].x + n.x * rr, pts[i].y + n.y * rr, pts[i].z + n.z * rr], [n.x, n.y, n.z], [c[0] * k, c[1] * k, c[2] * k], 0, 0, [0, 0, 0], 1 + layer);
      }
    }
    for (let i = 0; i < N - 1; i++) for (let s = 0; s < sides; s++) {
      const s2 = (s + 1) % sides, a = o + i * sides + s, b = o + i * sides + s2, c2 = o + (i + 1) * sides + s, d2 = o + (i + 1) * sides + s2;
      this.idx.push(a, b, c2, b, d2, c2);
    }
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aOff', new THREE.Float32BufferAttribute(this.off, 3));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(this.kind, 1));
    g.setIndex(this.idx);
    return g;
  }
}

export interface FolMatOpts { tex: THREE.Texture; bark?: THREE.Texture | null; sway?: boolean; cardFix?: number; cardMul?: number; translucency?: number }

const OFFSET_GLSL = `
  float rS_ = length(instanceMatrix[0].xyz), hS_ = length(instanceMatrix[1].xyz);
  float cs_ = (uCardFix > 0.0 ? uCardFix : clamp(sqrt(rS_ * hS_) * 0.2, 0.6, 1.25)) * uCardMul;
  transformed += aOff * cs_ / vec3(rS_, hS_, rS_);`;

export function makeFoliageMaterial(o: FolMatOpts): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const uCardMul = { value: o.cardMul ?? 1 };
  const bark = o.bark ?? null;
  const sway = !!o.sway;
  mat.userData.cardMul = uCardMul;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tFol = { value: o.tex }; sh.uniforms.uWind = wind; sh.uniforms.uCardMul = uCardMul;
    sh.uniforms.uCardFix = { value: o.cardFix ?? 0 };
    sh.uniforms.uSun = { value: SUN_DIR };
    sh.uniforms.uTrans = { value: o.translucency ?? 1 };
    if (bark) sh.uniforms.tBark = { value: bark };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uWind, uCardFix, uCardMul; attribute vec3 aOff; attribute float aKind;
        varying vec3 vLP; varying vec3 vON; varying float vKind; varying vec2 vFUv; varying vec3 vWP;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vKind = aKind; vFUv = uv;
        ${OFFSET_GLSL}
        vLP = (instanceMatrix * vec4(transformed, 1.0)).xyz - instanceMatrix[3].xyz;
        vON = normal;
        ${sway ? `
        float wy = max(transformed.y - 0.25, 0.0);
        float ph = instanceMatrix[3].x * 0.23 + instanceMatrix[3].z * 0.31;
        float gust = 0.6 + 0.4 * sin(uWind * 0.37 + ph * 0.5);
        float sw = sin(uWind * 1.7 + ph) * 0.03 + sin(uWind * 2.9 + ph * 1.7 + position.y * 5.0) * 0.012;
        transformed.x += sw * wy * wy * 2.2 * gust;
        transformed.z += sin(uWind * 1.3 + ph * 0.7) * 0.02 * wy * wy * 2.2 * gust;
        transformed += aOff * (0.05 * sin(uWind * 3.3 + dot(position, vec3(11.0, 7.0, 13.0)) + ph)) / vec3(rS_, hS_, rS_) * step(aKind, 0.5);
        ` : ''}
        vWP = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tFol; uniform vec3 uSun; uniform float uTrans;
        varying vec3 vLP; varying vec3 vON; varying float vKind; varying vec2 vFUv; varying vec3 vWP;
        ${bark ? 'uniform highp sampler2DArray tBark;' : ''}`)
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'))
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (vKind < 0.5) {
          vec4 lt = texture2D(tFol, vFUv);
          vec2 uvp = vFUv * vec2(2048.0, 1024.0);
          float lod = 0.5 * log2(max(max(dot(dFdx(uvp), dFdx(uvp)), dot(dFdy(uvp), dFdy(uvp))), 1e-4));
          if (lt.a < clamp(0.5 - 0.06 * max(lod, 0.0), 0.2, 0.5)) discard;
          diffuseColor.rgb *= lt.rgb;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${bark ? `if (vKind > 0.5) {
          vec3 bc = diffuseColor.rgb;
          vec3 bw = pow(abs(vON), vec3(4.0)); bw /= (bw.x + bw.z + 1e-3);
          float ly = vKind > 1.5 ? 1.0 : 0.0;
          vec3 bk = texture(tBark, vec3(vLP.zy / 1.2, ly)).rgb * bw.x + texture(tBark, vec3(vLP.xy / 1.2, ly)).rgb * bw.z;
          diffuseColor.rgb = bk * bc * 0.8;
        }` : ''}`)
      .replace('#include <opaque_fragment>', `
        if (vKind < 0.5) {
          vec3 V = normalize(cameraPosition - vWP);
          float back = pow(max(-dot(V, uSun), 0.0), 2.2);
          outgoingLight += diffuseColor.rgb * vec3(1.0, 0.92, 0.45) * back * 1.1 * uTrans;
        }
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `fol-${sway ? 's' : 'n'}-${bark ? 'b' : 'x'}-${o.cardFix ? 'f' : 'a'}`;
  return mat;
}

/** Depth material for the sun shadow map: same card offsets, alpha-tested with the atlas. */
export function makeFoliageDepthMaterial(o: FolMatOpts): THREE.MeshDepthMaterial {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  const uCardMul = { value: o.cardMul ?? 1 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tFol = { value: o.tex }; sh.uniforms.uCardMul = uCardMul; sh.uniforms.uCardFix = { value: o.cardFix ?? 0 };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uCardFix, uCardMul; attribute vec3 aOff; attribute float aKind; varying float vKind; varying vec2 vFUv;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vKind = aKind; vFUv = uv;
        ${OFFSET_GLSL}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tFol; varying float vKind; varying vec2 vFUv;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (vKind < 0.5 && texture2D(tFol, vFUv).a < 0.45) discard;`);
  };
  mat.customProgramCacheKey = () => `fol-depth-${o.cardFix ? 'f' : 'a'}`;
  mat.userData.cardMul = uCardMul;
  return mat;
}
