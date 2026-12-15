import type { Quality } from './quality';
import * as THREE from 'three';
import type { Assets } from './assets';

const DETAIL_GLSL = /* glsl */`
float th21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float tn(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(th21(i), th21(i+vec2(1,0)), f.x), mix(th21(i+vec2(0,1)), th21(i+vec2(1,1)), f.x), f.y);
}
`;
// Procedural close-up detail, faded in between ~60 m and ~10 m from the camera; the ortho stays the base colour.
const DETAIL_MAIN = /* glsl */`
{
  float d = length(vWP - cameraPosition);
  float fade = 1.0 - smoothstep(10.0, 60.0, d);
  if (fade > 0.001) {
    vec2 p = vWP.xz;
    vec3 b = diffuseColor.rgb;
    float green = smoothstep(0.0, 0.03, b.g - max(b.r, b.b) * 1.05);
    float coarse = tn(p*0.9)*0.5 + tn(p*3.1)*0.3 + tn(p*9.0)*0.2;            // 0.3-1 m patches
    float fineFade = 1.0 - smoothstep(4.0, 28.0, d);
    float blades = tn(vec2(p.x*70.0, p.y*22.0)) * 0.55 + tn(vec2(p.x*23.0, p.y*80.0)) * 0.45; // streaky grass
    float grit = tn(p*45.0)*0.5 + tn(p*120.0)*0.5;                          // gravel / soil grain
    float fine = mix(grit, blades, green);
    float k = (0.72 + 0.56*coarse) * mix(1.0, 0.65 + 0.7*fine, fineFade);
    vec3 tint = mix(vec3(1.0), vec3(0.93, 1.06, 0.86), green * (coarse - 0.5));
    diffuseColor.rgb = mix(b, b * k * tint, fade);
  }
}
`;

export class Heightmap {
  constructor(private a: Assets) {}
  /** bilinear ground height at world (x, z) */
  at(x: number, z: number): number {
    const t = this.a.meta.terrain;
    let gx = (x - t.x0) / t.cell, gz = (z - t.z0) / t.cell;
    gx = Math.min(Math.max(gx, 0), t.cols - 1.0001);
    gz = Math.min(Math.max(gz, 0), t.rows - 1.0001);
    const c = Math.floor(gx), r = Math.floor(gz), fx = gx - c, fz = gz - r;
    const h = this.a.heights, i = r * t.cols + c;
    const h00 = h[i], h10 = h[i + 1], h01 = h[i + t.cols], h11 = h[i + t.cols + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }
}

export function buildTerrain(a: Assets, renderer: THREE.WebGLRenderer, _q?: Quality): THREE.Mesh {
  const { cols, rows, cell, x0, z0 } = a.meta.terrain;
  const W = (cols - 1) * cell, Hh = (rows - 1) * cell;
  const n = cols * rows;
  const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), nor = new Float32Array(n * 3);
  const h = a.heights;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      pos[i * 3] = x0 + c * cell; pos[i * 3 + 1] = h[i]; pos[i * 3 + 2] = z0 + r * cell;
      uv[i * 2] = c / (cols - 1); uv[i * 2 + 1] = 1 - r / (rows - 1);
      const hl = h[r * cols + Math.max(c - 1, 0)], hr = h[r * cols + Math.min(c + 1, cols - 1)];
      const hu = h[Math.max(r - 1, 0) * cols + c], hd = h[Math.min(r + 1, rows - 1) * cols + c];
      const nx = (hl - hr) / (2 * cell), nz = (hu - hd) / (2 * cell);
      const l = Math.hypot(nx, 1, nz);
      nor[i * 3] = nx / l; nor[i * 3 + 1] = 1 / l; nor[i * 3 + 2] = nz / l;
    }
  }
  const idx = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i = r * cols + c;
      idx[k++] = i; idx[k++] = i + cols; idx[k++] = i + 1;
      idx[k++] = i + 1; idx[k++] = i + cols; idx[k++] = i + cols + 1;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x0 + W / 2, 0, z0 + Hh / 2), Math.hypot(W, Hh));
  const tex = new THREE.Texture(a.ortho);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  const mat = new THREE.MeshLambertMaterial({ map: tex });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = transformed;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;\n' + DETAIL_GLSL)
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + DETAIL_MAIN);
  };
  mat.customProgramCacheKey = () => 'terrain-detail';
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  m.frustumCulled = false;
  return m;
}
