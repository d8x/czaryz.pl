import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BuildingInfo } from './assets';
import type { Quality } from './quality';
import { getMaterials, layerMeans, layerTiles, type Materials } from './materials';

// Rural Polish plaster palette (sRGB), with repeats as weights: whites/creams dominate, pastel yellow/green/blue, grey cement render.
const PLASTER = [
  // whites / off-whites (most common)
  0xf3f1e8, 0xf3f1e8, 0xf6f3ea, 0xf6f3ea, 0xeeebe0, 0xeeebe0, 0xf0ede2,
  // cream, light beige
  0xefe4c4, 0xefe4c4, 0xf0e6c8, 0xe6d9bd, 0xe4d6bb, 0xddd0b8,
  // light grey
  0xd6d4cd, 0xcfcdc5, 0xc4c3bd,
  // pale yellow, pale salmon
  0xf2e8b4, 0xeadfa8, 0xeccbb8, 0xe6c0aa,
  // rare, desaturated pale green / blue
  0xdde4d4, 0xd5dde4,
];
const GREY_RENDER = [0xb9b9b3, 0xa9aaa4, 0xcfcdc5];
const BRICK_RED = [0x9c4a35, 0x8c3f2c, 0xa8573d, 0x7e3b2c];
const BRICK_SIL = [0xdad7cb, 0xcfccc0, 0xe2dfd3];
const WOOD = [0x7a5a3a, 0x6a5038, 0x5f4a36, 0x4e3c2c];
const LW = 512; // lookup texture width (texels); 4 texels per building

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return h >>> 0;
}

/** wall material ids: 0 plaster, 1 red brick, 2 silicate brick / blocks, 3 wood planks, 4 grey cement render */
function isOutbuilding(b: BuildingInfo, facFrac: number): boolean {
  if (b.func === 'farm') return true;
  if (b.func === 'house' || b.func === 'holiday_house' || b.func === 'shop' || b.func === 'fire_station') return false;
  return b.source !== 'construction' && (facFrac < 0.12 || (b.area > 140 && b.eave < 4.4));
}
// wall texture layers (walls group): 0 plaster, 1 baranek, 2 brick, 3 silicate brick, 4 blocks, 5 wood vertical, 6 wood horizontal, 7 concrete
function pickWall(b: BuildingInfo, h: number, facFrac: number): { type: number; hex: number; layer: number } {
  const r1 = ((h >>> 3) % 1000) / 1000, r2 = ((h >>> 13) % 1000) / 1000, r3 = ((h >>> 21) % 1000) / 1000;
  if (b.source === 'construction') return { type: 2, hex: 0xcfccc0, layer: 4 };
  if (b.func === 'fire_station') return { type: 0, hex: 0xe9e9e3, layer: 0 };
  if (isOutbuilding(b, facFrac)) {
    if (r1 < 0.34) return { type: 1, hex: BRICK_RED[Math.floor(r2 * BRICK_RED.length)], layer: 2 };
    if (r1 < 0.5) return { type: 2, hex: BRICK_SIL[Math.floor(r2 * BRICK_SIL.length)], layer: r3 < 0.5 ? 3 : 4 };
    if (r1 < 0.8) return { type: 3, hex: WOOD[Math.floor(r2 * WOOD.length)], layer: r3 < 0.6 ? 5 : 6 };
    return { type: 4, hex: GREY_RENDER[Math.floor(r2 * GREY_RENDER.length)], layer: 1 };
  }
  if (r1 < 0.04) return { type: 1, hex: BRICK_RED[Math.floor(r2 * BRICK_RED.length)], layer: 2 };
  if (r1 < 0.09) return { type: 2, hex: BRICK_SIL[Math.floor(r2 * BRICK_SIL.length)], layer: 3 };
  if (r1 < 0.17) return { type: 4, hex: GREY_RENDER[Math.floor(r2 * GREY_RENDER.length)], layer: 1 };
  return { type: 0, hex: PLASTER[Math.floor(r2 * PLASTER.length)], layer: r3 < 0.38 ? 1 : 0 };
}
// roof texture layers (roofs group): 0 blachodachowka, 1 trapez, 2 ceramic tiles, 3 eternit (asbestos-cement corrugated), 4 bitumen shingles
function pickRoof(b: BuildingInfo, h: number, special: boolean): number {
  if (special) return 1;
  const [r, g, bl] = b.roofRGB;
  const t = ((h >>> 9) % 1000) / 1000;
  const warm = r > bl + 16 && r >= g;
  const farm = isOutbuilding(b, 1) && b.func === 'farm';
  if (warm) return t < 0.72 ? 2 : t < 0.92 ? 0 : 1;
  if (farm || (b.area > 110 && b.eave < 4.4)) return t < 0.4 ? 3 : t < 0.8 ? 1 : 4;
  return t < 0.35 ? 0 : t < 0.6 ? 1 : t < 0.8 ? 4 : t < 0.9 ? 3 : 2;
}
/** per-building overrides keyed on the building's name / function (e.g. the village fire station + community hall, Czaryz 37) */
function isRemiza(b: BuildingInfo): boolean { return b.func === 'fire_station' || /remiza|świetlica/i.test(b.name ?? ''); }

function makeLookup(infos: BuildingInfo[], facFrac: Float32Array): THREE.DataTexture {
  const rows = Math.max(1, Math.ceil((infos.length * 4) / LW));
  const data = new Float32Array(LW * rows * 4);
  const c = new THREE.Color();
  infos.forEach((b, i) => {
    const h = hashStr(b.id || String(i));
    const o = i * 16;
    const wall = pickWall(b, h, facFrac[i] ?? 1);
    const remiza = isRemiza(b);
    const roofLayer = pickRoof(b, h, remiza);
    c.setHex(wall.hex); // sRGB hex -> linear
    // texel 0: wall colour, roof pattern (0 metal sheet, 1 tiles)
    data[o] = c.r; data[o + 1] = c.g; data[o + 2] = c.b; data[o + 3] = roofLayer;
    // texel 1: eave height, window seed, construction flag, wall material id
    data[o + 4] = b.eave > 0 ? b.eave : 3; // eave is height above ground
    data[o + 5] = ((h >>> 12) % 1000) / 1000;
    data[o + 6] = b.source === 'construction' ? 1 : 0;
    data[o + 7] = wall.type + 16 * wall.layer;
    // texel 2: roofRGB fallback (accepts 0..1 or 0..255, sRGB)
    const m = Math.max(...b.roofRGB) > 1 ? 255 : 1;
    c.setRGB(b.roofRGB[0] / m, b.roofRGB[1] / m, b.roofRGB[2] / m, THREE.SRGBColorSpace);
    data[o + 8] = c.r; data[o + 9] = c.g; data[o + 10] = c.b; data[o + 11] = 1;
    // texel 3: window frame (0 white, 1 brown), trim variation, curtain density, door colour id
    data[o + 12] = remiza ? 0 : ((h >>> 5) % 100) < 40 ? 1 : 0;
    data[o + 13] = remiza ? 1 : 0;   // special building id (1 = remiza)
    data[o + 14] = 0.3 + (((h >>> 22) % 100) / 100) * 0.6;
    data[o + 15] = (remiza ? 0 : (h >>> 27) % 4) + 4 * Math.min(Math.max(b.floors ?? 0, 0), 3);   // door colour id + 4 * floors (0 = unknown)
  });
  const t = new THREE.DataTexture(data, LW, rows, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

const COMMON_GLSL = /* glsl */`
uniform sampler2D tLookup;
flat varying float vB;
flat varying vec3 vWall;
varying vec2 vWUv;
varying float vFacade;
vec2 gGrad = vec2(0.0);       // height-field gradient (per metre of uv), applied to the normal later
vec2 gNUV = vec2(0.0);        // uv the gradient is expressed in (texture uv when a photo normal map is used)
bool gHasNUV = false;
float gRough = -1.0;          // roughness from the photo texture (<0: not set)
#ifdef USE_TEX
uniform highp sampler2DArray tTexA;
#ifdef TEX_N
uniform highp sampler2DArray tTexN;
#endif
uniform float uTile[8];
uniform vec3 uMean[8];
float lumaOf(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
#endif
float gGlassOut = 0.0;
float gMetalOut = 0.0;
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
// perturb the normal with a height field defined over the (u,v) metre coordinates; tangent frame from screen derivatives
vec3 uvPerturb(vec3 N, vec3 viewPos, vec2 uv, vec2 grad){
  vec3 q0 = dFdx(viewPos), q1 = dFdy(viewPos);
  vec2 st0 = dFdx(uv), st1 = dFdy(uv);
  vec3 q1p = cross(q1, N), q0p = cross(N, q0);
  vec3 T = q1p*st0.x + q0p*st1.x;
  vec3 B = q1p*st0.y + q0p*st1.y;
  float det = max(dot(T,T), dot(B,B));
  float sc = det == 0.0 ? 0.0 : inversesqrt(det);
  return normalize(N - (T*grad.x + B*grad.y) * sc);
}
// brick bond joint mask (1 = joint); bv = per-brick random
float brickJoint(vec2 w, out float bv){
  vec2 b = vec2(w.x/0.25, w.y/0.0833);
  float row = floor(b.y);
  b.x += 0.5*mod(row, 2.0);
  vec2 f = fract(b);
  vec2 fw2 = fwidth(b)*0.8 + 1e-3;
  float jx = 1.0 - smoothstep(0.045, 0.045 + fw2.x + 0.03, min(f.x, 1.0 - f.x));
  float jy = 1.0 - smoothstep(0.09, 0.09 + fw2.y + 0.05, min(f.y, 1.0 - f.y));
  bv = h11(floor(b.x)*7.3 + row*13.1);
  return max(jx, jy);
}
float plankGroove(vec2 w, out float pv){
  float x = w.x/0.15;
  float id = floor(x), f = fract(x);
  pv = h11(id*3.7 + 1.3);
  float fw1 = fwidth(x) + 1e-3;
  return 1.0 - smoothstep(0.04, 0.04 + fw1 + 0.03, min(f, 1.0 - f));
}
vec3 skyRefl(vec3 Rw){
  float t = clamp(Rw.y, 0.0, 1.0);
  vec3 sky = mix(vec3(0.52, 0.64, 0.80), vec3(0.14, 0.30, 0.68), pow(t, 0.55));
  vec3 gnd = vec3(0.10, 0.12, 0.07);
  return mix(gnd, sky, smoothstep(-0.12, 0.12, Rw.y));
}
`;

const VERT_DECL = /* glsl */`
attribute float aBuilding;
attribute float aFacade;
attribute vec3 aWall;
flat varying float vB;
flat varying vec3 vWall;
varying vec2 vWUv;
varying float vFacade;
`;

const WALL_FRAG = /* glsl */`
float gGlass = 0.0;
{
  int bi = int(vB + 0.5);
  vec4 L0 = lookup(bi*4), L1 = lookup(bi*4+1), L3 = lookup(bi*4+3);
  vec2 w = vWUv;
  float fwm = length(fwidth(w));                         // metres per pixel
  float grainFade = 1.0 - smoothstep(0.012, 0.05, fwm);  // fine detail only close up
  float eave = L1.x, seed = L1.y;
  int wt = int(L1.w + 0.5);
  int wl = wt / 16; wt -= wl * 16;
  float n = vnoise(w*1.7)*0.5 + vnoise(w*7.0)*0.3 + vnoise(w*37.0)*0.2;
  vec3 col = L0.rgb;
  #ifdef USE_TEX
  vec2 tuv = w / uTile[wl] + vec2(seed*7.31, seed*3.77);
  vec4 tA = texture(tTexA, vec3(tuv, float(wl)));
  vec2 tuvP = w / uTile[7] + vec2(seed*2.3, 0.37);
  vec4 tP = texture(tTexA, vec3(tuvP, 7.0));
  #ifdef TEX_N
  vec4 tN = texture(tTexN, vec3(tuv, float(wl)));
  #endif
  #endif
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
    float wallTop = vWall.z;
    bool isEaveSide = abs(wallTop - eave) < 0.35;
    // ---------- base surface ----------
    #ifdef USE_TEX
    {
      float lm = clamp(lumaOf(tA.rgb) / lumaOf(uMean[wl]), 0.4, 1.9);
      if (wt == 0 || wt == 4) {
        // plaster: palette colour from the building, luminance detail from the photo
        float rough = wt == 4 ? 1.25 : 1.0;
        col = L0.rgb * clamp(pow(lm, rough), 0.5, 1.7) * (0.94 + 0.12*n);
      } else if (wt == 1) {
        col = tA.rgb * (0.9 + 0.35*vnoise(w*0.35 + seed*20.0)) * mix(vec3(1.0), L0.rgb / vec3(0.30, 0.1, 0.05), 0.0);
      } else if (wt == 2) {
        col = tA.rgb * (wl == 3 ? 0.78 : 1.0) * (0.92 + 0.16*vnoise(w*0.4 + seed*20.0));
      } else {
        col = tA.rgb * (0.9 + 0.2*vnoise(w*0.5 + seed*20.0));
      }
      #ifdef TEX_N
      vec2 nxy = tN.rg*2.0 - 1.0;
      float nzz = sqrt(max(1.0 - dot(nxy, nxy), 0.1));
      gGrad = -nxy / nzz * 0.9;
      gNUV = tuv; gHasNUV = true;
      gRough = tN.b;
      #endif
    }
    #else
    if (wt == 1 || wt == 2) {
      float bv; float j = brickJoint(w, bv);
      #ifdef BLD_HI
      float bv1, bv2; float j1 = brickJoint(w + vec2(0.012, 0.0), bv1), j2 = brickJoint(w + vec2(0.0, 0.012), bv2);
      gGrad = -vec2(j1 - j, j2 - j) / 0.012 * 0.0035 * grainFade;
      #endif
      vec3 mortarC = wt == 1 ? vec3(0.42, 0.40, 0.36) : vec3(0.36, 0.35, 0.33);
      vec3 bc = col * (wt == 1 ? (0.72 + 0.55*bv) : (0.86 + 0.24*bv)) * (0.9 + 0.2*n);
      float jm = j * (0.35 + 0.65*grainFade);
      col = mix(bc, mortarC, jm * (wt == 1 ? 0.8 : 0.55));
      col *= 0.88 + 0.24*vnoise(w*0.6 + seed*20.0);
    } else if (wt == 3) {
      float pv; float g = plankGroove(w, pv);
      #ifdef BLD_HI
      float pv1; float g1 = plankGroove(w + vec2(0.01, 0.0), pv1);
      gGrad = -vec2(g1 - g, 0.0) / 0.01 * 0.004 * grainFade;
      #endif
      float grain = vnoise(vec2(w.x*60.0, w.y*3.0 + pv*40.0))*0.5 + vnoise(vec2(w.x*17.0, w.y*0.8))*0.5;
      col = col * (0.72 + 0.5*pv) * mix(1.0, 0.8 + 0.4*grain, grainFade);
      col = mix(col, col*0.35, g * (0.4 + 0.6*grainFade));
      col *= 0.9 + 0.2*vnoise(w*0.5 + seed*20.0);
    } else {
      // plaster / cement render
      float rough = wt == 4 ? 1.7 : 1.0;
      col *= (0.91 + 0.18*n);
      float grain = vnoise(w*110.0)*0.6 + vnoise(w*48.0)*0.4;
      col *= 1.0 + (grain - 0.5) * 0.16 * rough * grainFade;
      col *= 0.96 + 0.08*vnoise(w*vec2(0.9, 0.5) + seed*30.0);
      #ifdef BLD_HI
      float e = 0.015;
      float g0 = vnoise(w*38.0), gx = vnoise((w + vec2(e, 0.0))*38.0), gy = vnoise((w + vec2(0.0, e))*38.0);
      gGrad = vec2(gx - g0, gy - g0) / e * 0.0007 * rough * grainFade;
      #endif
    }
    #endif
    // ---------- dirt, damp, plinth ----------
    float streakN = vnoise(vec2(w.x*2.6 + seed*50.0, w.y*0.12));
    float streak = smoothstep(0.55, 0.85, streakN) * smoothstep(0.0, 1.2, eave - w.y + 0.6);
    #ifdef USE_TEX
    col *= 1.0 - 0.07*streak;
    #else
    col *= 1.0 - 0.13*streak;
    #endif
    float splash = (1.0 - smoothstep(0.0, 1.3, w.y)) * (0.45 + 0.55*vnoise(vec2(w.x*3.1, w.y*1.1 + seed*20.0)));
    #ifdef USE_TEX
    col *= 1.0 - 0.2*splash;
    #else
    col *= 1.0 - 0.3*splash;
    #endif
    float plinth = 1.0 - smoothstep(0.40, 0.46, w.y);   // (the remiza band starts at 0.62 m, above it)
    float spk = vnoise(w*25.0)*0.6 + vnoise(w*70.0)*0.4;
    #ifdef USE_TEX
    vec3 plC = tP.rgb * mix(0.85, 0.6, seed);
    #else
    vec3 plC = mix(vec3(0.26, 0.255, 0.25), vec3(0.18, 0.17, 0.16), seed) * (0.7 + 0.6*spk);
    #endif
    col = mix(col, plC, plinth * 0.92);
    col *= 1.0 - 0.45*smoothstep(0.46, 0.52, w.y) * (1.0 - smoothstep(0.52, 0.62, w.y));
    // ---------- eaves: gutter / overhang shadow ----------
    if (isEaveSide) {
      float es = smoothstep(eave - 0.55, eave - 0.02, w.y);
      col *= 1.0 - 0.42*es*es;
    }
    // ---------- openings ----------
    float fac = vFacade;
    const float CELL = 3.5;
    float wl = vWall.y;
    float nc = floor(wl / CELL);
    float ux = w.x - vWall.x - 0.5*(wl - nc*CELL);
    float cu = floor(ux / CELL), lu = ux - cu*CELL;
    bool inWall = wl >= 2.5 && nc >= 1.0 && cu >= 0.0 && cu < nc;
    bool door = inWall && fac > 0.5 && cu == floor(nc*0.5);
    float prob = fac > 0.5 ? 0.92 : 0.30;
    vec3 frameC = mix(vec3(0.88, 0.87, 0.83), vec3(0.20, 0.105, 0.055), L3.x);
    float nFloors = floor(L3.w / 4.0);          // 0 = unknown
    float doorId = L3.w - nFloors * 4.0;
    bool remiza = L3.y > 0.5;
    const vec3 REDC = vec3(0.85, 0.05, 0.04);
    if (remiza && fac > 0.5) {
      // wide red band at window height + red lettering above it (Czaryz 37, the fire station / community hall)
      float band = smoothstep(0.62, 0.68, w.y) * (1.0 - smoothstep(2.42, 2.48, w.y));   // starts above the grey plinth
      col = mix(col, REDC * (0.85 + 0.3*n), band);
      float wlen = vWall.y;
      float xl = w.x - vWall.x - (wlen - 4.5) * 0.5;
      if (wlen > 8.0 && xl > 0.0 && xl < 4.5 && w.y > 2.62 && w.y < 3.12) {
        float cid = floor(xl / 0.5), fx = fract(xl / 0.5), fy = (w.y - 2.62) / 0.5;
        float hh = h11(cid * 3.7 + 1.1);
        float stem = step(fx, 0.2) + step(0.72, fx) * step(0.35, hh);
        float bar = step(0.84, fy) * step(0.3, hh) + step(abs(fy - 0.5), 0.07) * step(0.5, hh) + step(fy, 0.16) * step(0.2, hh);
        float glyph = step(0.08, fx) * step(fx, 0.92) * clamp(stem + bar, 0.0, 1.0);
        col = mix(col, REDC, glyph);
      }
    }
    for (int fl = 0; fl < 2; fl++) {
      float sill = fl == 0 ? 0.9 : 3.65;
      if (!inWall || sill + 1.4 > eave - 0.25) continue;
      if (fl == 0 && door) continue;
      if (fl == 1 && (nFloors > 0.5 ? nFloors < 1.5 : eave < 5.4)) continue;
      if (h11(cu*3.1 + seed*91.7 + float(fl)*5.3 + fac*17.0) > prob) continue;
      vec2 p = vec2(lu, w.y);
      const float ft = 0.065;
      vec2 lo = vec2(1.08, sill - 0.02), hi = vec2(2.42, sill + 1.42);
      float outer = rect(p, lo, hi);
      float inner = rect(p, lo + ft, hi - ft);
      float mull = max(rect(p, vec2(1.725, lo.y), vec2(1.775, hi.y)), rect(p, vec2(lo.x, sill + 0.67), vec2(hi.x, sill + 0.73)));
      float sillR = rect(p, vec2(0.98, sill - 0.1), vec2(2.52, sill - 0.03));
      float under = rect(p, vec2(1.0, sill - 0.2), vec2(2.5, sill - 0.1));
      float surround = rect(p, vec2(0.99, sill - 0.03), vec2(2.51, sill + 1.5));
      float curtain = step(0.55, h11(cu + seed*33.0 + float(fl)*9.0)) * L3.z;
      vec3 room = mix(vec3(0.02, 0.025, 0.03), vec3(0.34, 0.28, 0.2) * (0.6 + 0.4*h11(cu*7.0 + seed)), curtain);
      float rev = smoothstep(hi.y - ft - 0.14, hi.y - ft, p.y) * 0.5 + (1.0 - smoothstep(lo.x + ft, lo.x + ft + 0.1, p.x)) * 0.3;
      col = mix(col, col*0.78, under*0.9);
      col = mix(col, col*0.9, surround * (1.0 - outer) * 0.5);
      col = mix(col, vec3(0.62, 0.61, 0.58) * (0.9 + 0.1*seed), sillR);
      col = mix(col, frameC, outer);
      col = mix(col, room * (1.0 - rev), inner);
      col = mix(col, frameC * 0.92, mull * outer);
      gGlass = max(gGlass, inner * (1.0 - mull));
    }
    if (door) {
      vec2 p = vec2(lu, w.y);
      float doorColId = doorId;
      vec3 dc = doorColId < 0.5 ? vec3(0.13, 0.058, 0.026) : doorColId < 1.5 ? vec3(0.028, 0.085, 0.045) : doorColId < 2.5 ? vec3(0.62, 0.61, 0.58) : vec3(0.03, 0.055, 0.115);
      float frame = rect(p, vec2(1.08, 0.0), vec2(2.42, 2.22));
      float leaf = rect(p, vec2(1.16, 0.03), vec2(2.34, 2.14));
      float panel = rect(p, vec2(1.3, 0.25), vec2(2.2, 1.0)) + rect(p, vec2(1.3, 1.2), vec2(2.2, 2.0));
      float handle = rect(p, vec2(2.15, 0.95), vec2(2.22, 1.1));
      float stp = rect(p, vec2(0.95, 0.0), vec2(2.55, 0.14));
      col = mix(col, vec3(0.42, 0.41, 0.4), stp);
      col = mix(col, remiza ? REDC : frameC, frame);
      col = mix(col, dc * (0.9 + 0.2*grainFade*vnoise(vec2(w.x*50.0, w.y*3.0))), leaf);
      col = mix(col, dc * 0.62, min(panel, 1.0) * leaf);
      col = mix(col, vec3(0.7, 0.62, 0.35), handle * leaf);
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
  float fwm = length(fwidth(q));
  float fade = 1.0 - smoothstep(0.03, 0.2, fwm);   // relief fades with distance (no aliasing)
  float seed = L1.y;
  float pat = 1.0;
  float n = vnoise(q*3.0)*0.6 + vnoise(q*17.0)*0.4;
  float e = 0.012;
  int rl = int(L0.a + 0.5);
  #ifdef USE_TEX
  vec2 tuv = vec2(q.y, q.x) / uTile[rl] + vec2(seed*5.3, seed*7.7);   // u = along the slope: ribs / tile columns run down the slope
  vec4 tA = texture(tTexA, vec3(tuv, float(rl)));
  #ifdef TEX_N
  vec4 tN = texture(tTexN, vec3(tuv, float(rl)));
  #endif
  {
    float lm = clamp(lumaOf(tA.rgb) / lumaOf(uMean[rl]), 0.35, 2.0);
    pat = pow(lm, 0.9) * (0.93 + 0.14*vnoise(q*vec2(0.5, 0.3) + seed*10.0));
    gMetalOut = (rl <= 1) ? 1.0 : 0.0;
    #ifdef TEX_N
    vec2 nxy = tN.rg*2.0 - 1.0;
    float nzz = sqrt(max(1.0 - dot(nxy, nxy), 0.1));
    gGrad = -nxy / nzz * 0.9;
    gNUV = tuv; gHasNUV = true;
    gRough = tN.b;
    #endif
  }
  #else
  if (rl == 0 || rl == 1 || rl == 3) {
    // blachodachowka: pressed tile profile. rows of 0.35 m along the slope, wave across every 0.37 m
    gMetalOut = 1.0;
    #ifdef BLD_HI
    float h0 = mprofile(q);
    gGrad = vec2(mprofile(q + vec2(e, 0.0)) - h0, mprofile(q + vec2(0.0, e)) - h0) / e * fade;
    #endif
    float row = floor(q.x/0.35);
    float strip = 0.94 + 0.1*h11(floor(q.y/1.1)*3.7 + row*0.31 + seed*40.0);
    float lap = 1.0 - 0.18*smoothstep(0.96, 1.0, fract(q.x/0.35));
    pat = mix(0.9, strip * lap, 0.5 + 0.5*fade) * (0.95 + 0.1*n);
    pat *= 0.9 + 0.2*vnoise(q*vec2(0.6, 0.3) + seed*10.0);
  } else {
    // ceramic tiles: rows across the slope every 0.33 m, 0.25 m wide, curved profile
    float rv = q.x/0.33, row = floor(rv);
    float cv = q.y/0.25 + 0.5*mod(row, 2.0), col = floor(cv);
    float fr = fract(rv), fc = fract(cv);
    float shade = 0.82 + 0.3*h11(col*5.1 + row*11.3 + seed*30.0);
    float edge = 0.5 + 0.5*smoothstep(0.0, 0.45, fr);
    float side = 1.0 - 0.3*(1.0 - smoothstep(0.0, 0.1, min(fc, 1.0 - fc)));
    pat = mix(0.92, shade * edge * side, 0.4 + 0.6*fade) * (0.94 + 0.1*n);
    #ifdef BLD_HI
    float h0 = tprofile(q);
    gGrad = vec2(tprofile(q + vec2(e, 0.0)) - h0, tprofile(q + vec2(0.0, e)) - h0) / e * fade;
    #endif
    float moss = smoothstep(0.6, 0.82, vnoise(q*vec2(0.9, 0.6) + seed*30.0)) * step(0.45, h11(seed*13.0));
    pat *= 1.0 - 0.28*moss;
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.78, 0.98, 0.7), moss);
  }
  #endif
  #ifdef USE_COLOR
    diffuseColor.rgb *= pat;
  #else
    diffuseColor.rgb = lookup(bi*4+2).rgb * pat;
  #endif
}
`;

const ROOF_PROFILES = /* glsl */`
float mprofile(vec2 P){
  float f = fract(P.x/0.35);
  float st = f < 0.84 ? f*0.0255 : (1.0 - f)*0.1275;
  return st + (0.5 + 0.5*sin(P.y/0.37*6.2832)) * 0.011;
}
float tprofile(vec2 P){
  float f = fract(P.x/0.33);
  float c = fract(P.y/0.25 + 0.5*mod(floor(P.x/0.33), 2.0));
  return f*0.02 + (0.5 - 0.5*cos(c*6.2832)) * 0.006;
}
`;

function pad8(v: number[], fill: number): number[] { const o = v.slice(0, 8); while (o.length < 8) o.push(fill); return o; }
function pad8v(v: THREE.Vector3[]): THREE.Vector3[] { const o = v.slice(0, 8); while (o.length < 8) o.push(new THREE.Vector3(1, 1, 1)); return o; }

function makeMaterial(kind: 'walls' | 'roofs', lookup: THREE.DataTexture, hasColor: boolean, hi: boolean, tex: Materials | null): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    roughness: kind === 'walls' ? 0.95 : 0.7, metalness: 0, side: THREE.DoubleSide, vertexColors: hasColor,
  });
  mat.defines = {};
  if (hi) mat.defines.BLD_HI = '';
  const grp = tex ? (kind === 'walls' ? tex.walls : tex.roofs) : null;
  if (grp) { mat.defines.USE_TEX = ''; if (grp.nr) mat.defines.TEX_N = ''; }
  const isRoof = kind === 'roofs';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tLookup = { value: lookup };
    if (grp) {
      sh.uniforms.tTexA = { value: grp.a };
      if (grp.nr) sh.uniforms.tTexN = { value: grp.nr };
      sh.uniforms.uTile = { value: pad8(layerTiles(grp), 1) };
      sh.uniforms.uMean = { value: pad8v(layerMeans(grp)) };
    }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_DECL)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vB = aBuilding; vWUv = uv; vWall = ${isRoof ? 'vec3(0.0)' : 'aWall'}; ${isRoof ? 'vFacade = 0.0;' : 'vFacade = aFacade;'}`);
    const frag = isRoof ? ROOF_FRAG : WALL_FRAG;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + COMMON_GLSL + (isRoof ? ROOF_PROFILES : ''))
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + frag)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        ${isRoof ? 'roughnessFactor = mix(0.82, 0.4, gMetalOut);' : 'roughnessFactor = mix(roughnessFactor, 0.1, gGlassOut);'}
        if (gRough >= 0.0) roughnessFactor = ${isRoof ? 'mix(max(gRough, 0.35), 0.4, 0.0)' : 'mix(gRough, 0.1, gGlassOut)'};`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        ${isRoof ? 'metalnessFactor = 0.45 * gMetalOut;' : ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        #ifdef BLD_HI
        normal = uvPerturb(normal, -vViewPosition, gHasNUV ? gNUV : vWUv, gGrad);
        #endif`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec3 Vv = normalize(vViewPosition);
          float ndv = clamp(abs(dot(normal, Vv)), 0.0, 1.0);
          vec3 Rw = inverseTransformDirection(reflect(-Vv, normal), viewMatrix);
          ${isRoof ? `
          float fr = 0.03 + 0.97 * pow(1.0 - ndv, 5.0);
          totalEmissiveRadiance += gMetalOut * skyRefl(Rw) * (0.05 + fr * 0.6);` : `
          if (gGlassOut > 0.01) {
            float fr = 0.05 + 0.95 * pow(1.0 - ndv, 4.0);
            float sheen = 0.85 + 0.3 * smoothstep(0.3, 0.7, fract(vWUv.x * 0.55 + vWUv.y * 0.8));
            totalEmissiveRadiance += gGlassOut * skyRefl(Rw) * (0.1 + fr * 0.85) * sheen;
          }`}
        }`);
  };
  mat.customProgramCacheKey = () => 'bld3-' + kind + (hasColor ? '-c' : '') + (hi ? '-hi' : '') + (grp ? (grp.nr ? '-tn' : '-t') : '');
  return mat;
}

/** Per-vertex (uMin, length) of the planar wall each vertex belongs to (walls grouped by building + plane). */
function computeWallLengths(g: THREE.BufferGeometry, bAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
  const idx = g.index;
  const triCount = (idx ? idx.count : pos.count) / 3;
  const vi = (t: number, k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  const groups = new Map<string, { lo: number; hi: number; top: number }>();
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
    if (!gr) groups.set(key, (gr = { lo: Infinity, hi: -Infinity, top: -Infinity }));
    for (const v of [a, b, c]) { const u = uv.getX(v); if (u < gr.lo) gr.lo = u; if (u > gr.hi) gr.hi = u; const y = uv.getY(v); if (y > gr.top) gr.top = y; }
  }
  const out = new Float32Array(pos.count * 3);
  for (let t = 0; t < triCount; t++) {
    const gr = groups.get(triKey[t]);
    for (let k = 0; k < 3; k++) {
      const v = vi(t, k);
      out[v * 3] = gr ? gr.lo : 0; out[v * 3 + 1] = gr ? gr.hi - gr.lo : 0; out[v * 3 + 2] = gr ? gr.top : 0;
    }
  }
  return new THREE.BufferAttribute(out, 3);
}

/** Entrance porch (own small gable) + chimney for the fire station / community hall, placed from its footprint. */
function remizaDetails(b: BuildingInfo): THREE.Group {
  const grp = new THREE.Group();
  const fp = b.footprint, n = fp.length;
  let cx = 0, cz = 0;
  for (const p of fp) { cx += p[0]; cz += p[1]; }
  cx /= n; cz /= n;
  // road-facing facade: of the two longest edges, the one whose outward normal points furthest north (-z, towards the crossroads)
  const edges = fp.map((p, i) => ({ a: p, b: fp[(i + 1) % n], len: Math.hypot(fp[(i + 1) % n][0] - p[0], fp[(i + 1) % n][1] - p[1]) }));
  const long = edges.sort((e1, e2) => e2.len - e1.len).slice(0, 2);
  let best: { x: number; z: number; dx: number; dz: number; nx: number; nz: number; score: number } | null = null;
  for (const e of long) {
    const dx = (e.b[0] - e.a[0]) / e.len, dz = (e.b[1] - e.a[1]) / e.len;
    const mx = (e.a[0] + e.b[0]) / 2, mz = (e.a[1] + e.b[1]) / 2;
    let nx = dz, nz = -dx;                                  // a normal; flip to point away from the centroid
    if (nx * (mx - cx) + nz * (mz - cz) < 0) { nx = -nx; nz = -nz; }
    const score = -nz;
    if (!best || score > best.score) best = { x: mx, z: mz, dx, dz, nx, nz, score };
  }
  if (!best) return grp;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const c = new THREE.Color();
  const quad = (pts: number[][], hex: number) => {
    const o = pos.length / 3;
    c.setHex(hex);
    for (const p of pts) { pos.push(p[0], p[1], p[2]); col.push(c.r, c.g, c.b); }
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    if (pts.length === 3) idx.length -= 3;
  };
  const W = 1.6, D = 1.9, H = 2.7, RIDGE = 3.75, WALL = 0xe9e9e3, ROOF = 0x7a8088;
  // local frame: x along the facade, y up, z out of the facade
  quad([[-W, 0, D], [W, 0, D], [W, H, D], [-W, H, D]], WALL);
  quad([[W, 0, D], [W, 0, 0], [W, H, 0], [W, H, D]], WALL);
  quad([[-W, 0, 0], [-W, 0, D], [-W, H, D], [-W, H, 0]], WALL);
  quad([[-W, H, D], [W, H, D], [0, RIDGE - 0.15, D]], WALL);                         // front gable triangle
  quad([[-0.95, 0.0, D + 0.02], [0.95, 0.0, D + 0.02], [0.95, 2.3, D + 0.02], [-0.95, 2.3, D + 0.02]], 0xb01c1c);   // red surround
  quad([[-0.78, 0.0, D + 0.03], [0.78, 0.0, D + 0.03], [0.78, 2.15, D + 0.03], [-0.78, 2.15, D + 0.03]], 0x4a2a16); // brown door
  quad([[-W - 0.3, H - 0.1, -0.1], [-W - 0.3, H - 0.1, D + 0.3], [0, RIDGE, D + 0.3], [0, RIDGE, -0.1]], ROOF);
  quad([[0, RIDGE, -0.1], [0, RIDGE, D + 0.3], [W + 0.3, H - 0.1, D + 0.3], [W + 0.3, H - 0.1, -0.1]], ROOF);
  const g = new THREE.BufferGeometry();
  const world: number[] = [];
  const y0 = b.ground;
  for (let i = 0; i < pos.length; i += 3) {
    const lx = pos[i], ly = pos[i + 1], lz = pos[i + 2];
    world.push(best.x + best.dx * lx + best.nx * lz, y0 + ly, best.z + best.dz * lx + best.nz * lz);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(world, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  const porch = new THREE.Mesh(g, mat);
  porch.castShadow = porch.receiveShadow = true;
  porch.frustumCulled = false;
  grp.add(porch);
  // chimney on the ridge, a few metres along the long axis from the centre
  const lx = best.dx, lz = best.dz;
  const chim = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.9, 0.55), new THREE.MeshStandardMaterial({ color: 0x8c8782, roughness: 0.95 }));
  chim.position.set(cx + lx * 5.5, y0 + b.ridge - 0.5, cz + lz * 5.5);
  chim.rotation.y = -Math.atan2(lz, lx);
  chim.castShadow = true;
  grp.add(chim);
  return grp;
}

export interface BuildingsResult { group: THREE.Group; walls?: THREE.Mesh; roofs?: THREE.Mesh }

export async function buildBuildings(glb: ArrayBuffer, infos: BuildingInfo[], q: Quality): Promise<BuildingsResult> {
  const gltf = await new GLTFLoader().parseAsync(glb, '');
  const group = new THREE.Group();
  const res: BuildingsResult = { group };
  const meshes: THREE.Mesh[] = [];
  gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  // fraction of each building's wall vertices that face a road (outbuildings have almost none)
  const facSum = new Float32Array(infos.length), facCnt = new Float32Array(infos.length);
  for (const m of meshes) {
    const g = m.geometry as THREE.BufferGeometry;
    const bA = g.getAttribute('_building') ?? g.getAttribute('_BUILDING');
    const fA = g.getAttribute('_facade') ?? g.getAttribute('_FACADE');
    if (!bA || !fA) continue;
    for (let i = 0; i < bA.count; i++) { const b = Math.round(bA.getX(i)); if (b >= 0 && b < infos.length) { facSum[b] += fA.getX(i); facCnt[b]++; } }
  }
  const facFrac = new Float32Array(infos.length);
  for (let i = 0; i < infos.length; i++) facFrac[i] = facCnt[i] ? facSum[i] / facCnt[i] : 1;
  const lookup = makeLookup(infos, facFrac);
  const hi = q.level !== 'low';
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
    const mesh = new THREE.Mesh(g, makeMaterial(isRoof ? 'roofs' : 'walls', lookup, isRoof && hasColor, hi, getMaterials()));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = isRoof ? 'roofs' : 'walls';
    if (isRoof) res.roofs = mesh; else res.walls = mesh;
    group.add(mesh);
  }
  for (const b of infos) if (isRemiza(b) && b.footprint.length >= 3) group.add(remizaDetails(b));
  return res;
}
