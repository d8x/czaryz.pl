import type { Quality } from './quality';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BuildingInfo } from './assets';

const WALL_COLORS = [0xf3f0e6, 0xece2c8, 0xdccdaa, 0xe9dfa9, 0xcdcdc7, 0xe7cbbf, 0xcfdac0, 0xc3d2dc, 0xe3d2b8, 0xf0e8d0];
const LW = 512; // lookup texture width (texels); 4 texels per building

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return h >>> 0;
}

function makeLookup(infos: BuildingInfo[]): THREE.DataTexture {
  const rows = Math.max(1, Math.ceil((infos.length * 4) / LW));
  const data = new Float32Array(LW * rows * 4);
  const c = new THREE.Color();
  infos.forEach((b, i) => {
    const h = hashStr(b.id || String(i));
    const o = i * 16;
    c.setHex(WALL_COLORS[h % WALL_COLORS.length]); // sRGB hex -> linear
    // texel 0: wall colour, roof pattern (0 metal sheet, 1 tiles)
    data[o] = c.r; data[o + 1] = c.g; data[o + 2] = c.b; data[o + 3] = (h >>> 8) % 100 < 45 ? 0 : 1;
    // texel 1: eave height, window seed, construction flag, door cell
    data[o + 4] = b.eave > 0 ? b.eave : 3; // eave is height above ground
    data[o + 5] = ((h >>> 12) % 1000) / 1000;
    data[o + 6] = b.source === 'construction' ? 1 : 0;
    data[o + 7] = 1 + ((h >>> 20) % 2) * 0;
    // texel 2: roofRGB fallback (accepts 0..1 or 0..255, sRGB)
    const m = Math.max(...b.roofRGB) > 1 ? 255 : 1;
    c.setRGB(b.roofRGB[0] / m, b.roofRGB[1] / m, b.roofRGB[2] / m, THREE.SRGBColorSpace);
    data[o + 8] = c.r; data[o + 9] = c.g; data[o + 10] = c.b; data[o + 11] = 1;
  });
  const t = new THREE.DataTexture(data, LW, rows, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

const COMMON_GLSL = /* glsl */`
uniform sampler2D tLookup;
flat varying float vB;
flat varying vec2 vWall;
varying vec2 vWUv;
varying float vFacade;
float h11(float n){ return fract(sin(n*127.1)*43758.5453); }
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y);
}
float rect(vec2 p, vec2 lo, vec2 hi){
  vec2 w = fwidth(p)*0.75 + 1e-4;
  vec2 a = smoothstep(lo-w, lo+w, p) * (1.0 - smoothstep(hi-w, hi+w, p));
  return a.x*a.y;
}
vec4 lookup(int texel){ return texelFetch(tLookup, ivec2(texel % ${LW}, texel / ${LW}), 0); }
`;

const VERT_DECL = /* glsl */`
attribute float aBuilding;
attribute float aFacade;
attribute vec2 aWall;
flat varying float vB;
flat varying vec2 vWall;
varying vec2 vWUv;
varying float vFacade;
`;

const WALL_FRAG = /* glsl */`
float gGlass = 0.0;
{
  int bi = int(vB + 0.5);
  vec4 L0 = lookup(bi*4), L1 = lookup(bi*4+1);
  vec2 w = vWUv;
  float n = vnoise(w*1.7)*0.5 + vnoise(w*7.0)*0.3 + vnoise(w*37.0)*0.2;
  vec3 col = L0.rgb * (0.86 + 0.26*n);
  float eave = L1.x, seed = L1.y;
  if (L1.z > 0.5) {
    // construction site: grey concrete blocks
    vec2 b = vec2(w.x/0.40, w.y/0.20);
    float row = floor(b.y);
    b.x += 0.5*mod(row, 2.0);
    vec2 f = fract(b);
    float mortar = min(step(f.x, 0.05) + step(f.y, 0.10), 1.0);
    float bv = h11(floor(b.x)*7.0 + row*13.0 + seed*50.0);
    col = mix(vec3(0.16 + 0.07*bv), vec3(0.30), mortar) * (0.85 + 0.3*n);
  } else {
    float fac = vFacade;
    col = mix(col, col*0.32 + vec3(0.01), 1.0 - smoothstep(0.42, 0.55, w.y)); // plinth
    const float CELL = 3.5;
    float wl = vWall.y;                                  // wall length (m), computed at load
    float nc = floor(wl / CELL);                         // whole window cells that fit
    float ux = w.x - vWall.x - 0.5*(wl - nc*CELL);       // u re-centred so cells are symmetric on the wall
    float cu = floor(ux / CELL), lu = ux - cu*CELL;
    bool inWall = wl >= 2.5 && nc >= 1.0 && cu >= 0.0 && cu < nc;
    bool door = inWall && fac > 0.5 && cu == floor(nc*0.5);
    float prob = fac > 0.5 ? 0.92 : 0.30;
    for (int fl = 0; fl < 2; fl++) {
      float sill = fl == 0 ? 0.9 : 3.65;
      if (!inWall || sill + 1.4 > eave - 0.25) continue;
      if (fl == 0 && door) continue;
      if (fl == 1 && eave < 5.4) continue;
      if (h11(cu*3.1 + seed*91.7 + float(fl)*5.3 + fac*17.0) > prob) continue;
      vec2 p = vec2(lu, w.y);
      float frame = rect(p, vec2(1.08, sill - 0.07), vec2(2.42, sill + 1.47));
      float pane = rect(p, vec2(1.17, sill + 0.02), vec2(2.33, sill + 1.38));
      float bar = max(rect(p, vec2(1.73, sill), vec2(1.77, sill + 1.4)), rect(p, vec2(1.15, sill + 0.68), vec2(2.35, sill + 0.72)));
      float ledge = rect(p, vec2(1.0, sill - 0.12), vec2(2.5, sill - 0.07));
      float curtain = step(0.7, h11(cu + seed*33.0 + float(fl)*9.0));
      vec3 glass = mix(vec3(0.05, 0.08, 0.11), vec3(0.45, 0.40, 0.30), curtain*0.8);
      col = mix(col, col*0.7, ledge);
      col = mix(col, vec3(0.85), frame);
      col = mix(col, glass, pane);
      col = mix(col, vec3(0.85), bar*pane);
      gGlass = max(gGlass, pane*(1.0-bar));
    }
    if (door) {
      vec2 p = vec2(lu, w.y);
      float frame = rect(p, vec2(1.1, 0.0), vec2(2.4, 2.17));
      float leaf = rect(p, vec2(1.2, 0.02), vec2(2.3, 2.1));
      vec3 dc = mix(vec3(0.10, 0.045, 0.02), vec3(0.02, 0.06, 0.09), step(0.5, h11(seed*17.0)));
      col = mix(col, vec3(0.7), frame);
      col = mix(col, dc, leaf);
    }
  }
  diffuseColor.rgb = col;
  gGlassOut = gGlass;
}
`;

const ROOF_FRAG = /* glsl */`
{
  int bi = int(vB + 0.5);
  vec4 L0 = lookup(bi*4), L1 = lookup(bi*4+1);
  vec2 q = vWUv; // u along slope, v along ridge
  float pat = 1.0;
  float n = vnoise(q*3.0)*0.6 + vnoise(q*17.0)*0.4;
  if (L0.a < 0.5) {
    // standing-seam metal sheet: seams run along u every 0.55 m in v
    float s = q.y/0.55, id = floor(s), f = fract(s);
    float seam = smoothstep(0.0, 0.05, f) * (1.0 - smoothstep(0.93, 1.0, f));
    float strip = 0.92 + 0.12*h11(id*3.7 + L1.y*40.0);
    float lap = 1.0 - 0.15*smoothstep(0.97, 1.0, fract(q.x/2.2));
    pat = (0.78 + 0.22*seam) * strip * lap;
    pat *= 0.94 + 0.1*n;
  } else {
    // ceramic tiles: rows across the slope every 0.33 m, 0.25 m wide
    float rv = q.x/0.33, row = floor(rv);
    float cv = q.y/0.25 + 0.5*mod(row, 2.0), col = floor(cv);
    float fr = fract(rv), fc = fract(cv);
    float shade = 0.86 + 0.22*h11(col*5.1 + row*11.3 + L1.y*30.0);
    float edge = 0.55 + 0.45*smoothstep(0.0, 0.5, fr);
    float side = 1.0 - 0.25*(1.0 - smoothstep(0.0, 0.08, fc));
    pat = shade * edge * side * (0.94 + 0.1*n);
  }
  #ifdef USE_COLOR
    diffuseColor.rgb *= pat;
  #else
    diffuseColor.rgb = lookup(bi*4+2).rgb * pat;
  #endif
}
`;

function makeMaterial(kind: 'walls' | 'roofs', lookup: THREE.DataTexture, hasColor: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    roughness: kind === 'walls' ? 0.95 : 0.7, metalness: 0, side: THREE.DoubleSide, vertexColors: hasColor,
  });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tLookup = { value: lookup };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_DECL)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vB = aBuilding; vWUv = uv; vWall = ${kind === 'walls' ? 'aWall' : 'vec2(0.0)'}; ${kind === 'walls' ? 'vFacade = aFacade;' : 'vFacade = 0.0;'}`);
    const frag = kind === 'walls' ? WALL_FRAG : ROOF_FRAG;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + COMMON_GLSL + '\nfloat gGlassOut = 0.0;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + frag.replace('float gGlass = 0.0;', 'float gGlass = 0.0;'))
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, 0.12, gGlassOut);');
  };
  mat.customProgramCacheKey = () => 'bld-' + kind + (hasColor ? '-c' : '');
  return mat;
}

/** Per-vertex (uMin, length) of the planar wall each vertex belongs to (walls grouped by building + plane). */
function computeWallLengths(g: THREE.BufferGeometry, bAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
  const idx = g.index;
  const triCount = (idx ? idx.count : pos.count) / 3;
  const vi = (t: number, k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  const groups = new Map<string, { lo: number; hi: number }>();
  const triKey: string[] = new Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = vi(t, 0), b = vi(t, 1), c = vi(t, 2);
    const ux = pos.getX(b) - pos.getX(a), uz = pos.getZ(b) - pos.getZ(a);
    const vx = pos.getX(c) - pos.getX(a), vz = pos.getZ(c) - pos.getZ(a);
    const uy = pos.getY(b) - pos.getY(a), vy = pos.getY(c) - pos.getY(a);
    let nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, nz);
    if (nl < 1e-9) { triKey[t] = ''; continue; }
    nx /= nl; nz /= nl;
    if (nx < -1e-4 || (Math.abs(nx) <= 1e-4 && nz < 0)) { nx = -nx; nz = -nz; } // orientation-independent
    const off = nx * pos.getX(a) + nz * pos.getZ(a);
    const key = `${Math.round(bAttr.getX(a))}|${Math.round(Math.atan2(nz, nx) * 50)}|${Math.round(off * 10)}`;
    triKey[t] = key;
    let gr = groups.get(key);
    if (!gr) groups.set(key, (gr = { lo: Infinity, hi: -Infinity }));
    for (const v of [a, b, c]) { const u = uv.getX(v); if (u < gr.lo) gr.lo = u; if (u > gr.hi) gr.hi = u; }
  }
  const out = new Float32Array(pos.count * 2);
  for (let t = 0; t < triCount; t++) {
    const gr = groups.get(triKey[t]);
    for (let k = 0; k < 3; k++) {
      const v = vi(t, k);
      out[v * 2] = gr ? gr.lo : 0; out[v * 2 + 1] = gr ? gr.hi - gr.lo : 0;
    }
  }
  return new THREE.BufferAttribute(out, 2);
}

export interface BuildingsResult { group: THREE.Group; walls?: THREE.Mesh; roofs?: THREE.Mesh }

export async function buildBuildings(glb: ArrayBuffer, infos: BuildingInfo[], _q?: Quality): Promise<BuildingsResult> {
  const gltf = await new GLTFLoader().parseAsync(glb, '');
  const lookup = makeLookup(infos);
  const group = new THREE.Group();
  const res: BuildingsResult = { group };
  const meshes: THREE.Mesh[] = [];
  gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  for (const m of meshes) {
    const g = m.geometry as THREE.BufferGeometry;
    const bAttr = g.getAttribute('_building') ?? g.getAttribute('_BUILDING');
    if (!bAttr) { console.warn('buildings.glb mesh without _BUILDING:', m.name); continue; }
    g.setAttribute('aBuilding', bAttr);
    const hasColor = !!g.getAttribute('color');
    const isRoof = /roof/i.test(m.name) || /roof/i.test(m.parent?.name ?? '') || (hasColor && !g.getAttribute('_facade'));
    if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bAttr.count * 2), 2));
    if (!isRoof) {
      g.setAttribute('aWall', computeWallLengths(g, bAttr));
      const f = g.getAttribute('_facade') ?? g.getAttribute('_FACADE');
      g.setAttribute('aFacade', f ?? new THREE.BufferAttribute(new Float32Array(bAttr.count), 1));
    }
    const mesh = new THREE.Mesh(g, makeMaterial(isRoof ? 'roofs' : 'walls', lookup, isRoof && hasColor));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = isRoof ? 'roofs' : 'walls';
    if (isRoof) res.roofs = mesh; else res.walls = mesh;
    group.add(mesh);
  }
  return res;
}
