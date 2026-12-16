import { buildRoadMask } from './roadmask';
import { fetchRetry } from './net';
import * as THREE from 'three';
import type { Assets } from './assets';
import type { Quality } from './quality';
import { getMaterials, layerMeans, layerTiles } from './materials';

const DETAIL_GLSL = /* glsl */`
float th21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float tn(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(th21(i), th21(i+vec2(1,0)), f.x), mix(th21(i+vec2(0,1)), th21(i+vec2(1,1)), f.x), f.y);
}
uniform sampler2D tRoadMask; uniform vec4 uMaskBox;
float relief(vec2 p){ return tn(p*2.7)*0.6 + tn(p*9.0)*0.3 + tn(p*31.0)*0.2; }
#ifdef USE_TEX
uniform highp sampler2DArray tGndA;
#ifdef TEX_N
uniform highp sampler2DArray tGndN;
#endif
uniform float uGTile[4];
uniform vec3 uGMean[4];
vec4 gW = vec4(0.0);   // grass / dirt / gravel weights, w = distance fade (set in the colour pass, used by the normal pass)
float lumaG(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
#endif
`;
// Sampling of the orthophoto: one image, or 2x2 tiles (explicit-gradient lookups so mip levels match across the seams).
const SAMPLE_GLSL = /* glsl */`
varying vec2 vTUv;
#ifdef TILES
uniform sampler2D tTile0; uniform sampler2D tTile1; uniform sampler2D tTile2; uniform sampler2D tTile3;
vec4 tileLod(int id, vec2 l, float lod){
  if (id == 0) return textureLod(tTile0, l, lod);
  if (id == 1) return textureLod(tTile1, l, lod);
  if (id == 2) return textureLod(tTile2, l, lod);
  return textureLod(tTile3, l, lod);
}
vec4 orthoSample(vec2 uv){
  vec2 g = vec2(uv.x * 2.0, (1.0 - uv.y) * 2.0);
  vec2 gc = clamp(g, 0.0, 1.9999);
  vec2 id = floor(gc);
  // tiny inset so the bilinear footprint never reads outside the tile
  vec2 l = vec2(fract(gc.x), 1.0 - fract(gc.y));
  vec2 sz = vec2(textureSize(tTile0, 0));
  vec2 hts = 0.5 / sz;   // tiles don't overlap: keep the bilinear footprint inside each tile (half texel)
  l = clamp(l, hts, 1.0 - hts);
  vec2 dx = dFdx(vec2(g.x, -g.y)), dy = dFdy(vec2(g.x, -g.y));
  vec4 c;
  if (id.y < 0.5) c = id.x < 0.5 ? textureGrad(tTile0, l, dx, dy) : textureGrad(tTile1, l, dx, dy);
  else c = id.x < 0.5 ? textureGrad(tTile2, l, dx, dy) : textureGrad(tTile3, l, dx, dy);
  // The pipeline's tiles differ by a few % in brightness along their shared edges, which shows as a seam line.
  // Feather it: within SEAM texels of an edge, scale towards the average of both sides' (blurred) edge colours.
  const float SEAM = 16.0, LOD = 1.5;
  float ex = (g.x - 1.0) * sz.x, ey = (g.y - 1.0) * sz.y;
  if (abs(ex) < SEAM) {
    int row = id.y < 0.5 ? 0 : 2;
    vec3 eA = tileLod(row, vec2(1.0 - hts.x, l.y), LOD).rgb, eB = tileLod(row + 1, vec2(hts.x, l.y), LOD).rgb;
    float w = 1.0 - smoothstep(0.0, SEAM, abs(ex));
    c.rgb *= pow((eB + 0.02) / (eA + 0.02), vec3((ex < 0.0 ? 0.5 : -0.5) * w));
  }
  if (abs(ey) < SEAM) {
    int col = id.x < 0.5 ? 0 : 1;
    vec3 eA = tileLod(col, vec2(l.x, hts.y), LOD).rgb, eB = tileLod(col + 2, vec2(l.x, 1.0 - hts.y), LOD).rgb;
    float w = 1.0 - smoothstep(0.0, SEAM, abs(ey));
    c.rgb *= pow((eB + 0.02) / (eA + 0.02), vec3((ey < 0.0 ? 0.5 : -0.5) * w));
  }
  return c;
}
#else
uniform sampler2D tOrtho;
vec4 orthoSample(vec2 uv){ return texture2D(tOrtho, uv); }
#endif
`;
// Colour grade + procedural close-up detail, faded in between ~60 m and ~10 m from the camera; the ortho stays the base colour.
const DETAIL_MAIN = /* glsl */`
{
  vec3 b = diffuseColor.rgb;
  // global grade: a little more saturation, greens richer and less grey
  float lum = dot(b, vec3(0.2126, 0.7152, 0.0722));
  float green = smoothstep(0.0, 0.04, b.g - max(b.r, b.b) * 1.03);
  float blueCast = clamp((b.b - max(b.r, b.g) * 0.98) / (lum + 0.02) * 3.0, 0.0, 1.0);  // baked ortho shadows are bluish
  b = mix(b, vec3(lum) * vec3(1.1, 1.04, 0.84), blueCast * 0.4);
  // the ortho is already de-shadowed; the lighting + tone mapping (exposure 0.55, ACES) still render it ~40% darker, so lift the albedo
  float lum2 = dot(b, vec3(0.2126, 0.7152, 0.0722));
  b += vec3(0.040, 0.050, 0.024) * (1.0 - smoothstep(0.0, 0.12, lum2));   // fill remaining dark smudges (tree shadows, wet soil)
  b *= 1.34;
  b = mix(vec3(dot(b, vec3(0.2126, 0.7152, 0.0722))), b, 1.18);
  b = mix(b, b * vec3(0.93, 1.13, 0.74), green * 0.5);
  // dull grey-green meadow pixels (dry grass in the ortho) get a fresher sunny-meadow tint; bright / dark pixels (roofs, gravel, asphalt) stay
  float meadow = (1.0 - green) * (1.0 - smoothstep(0.30, 0.55, lum)) * smoothstep(0.02, 0.07, lum);
  b = mix(b, b * vec3(0.90, 1.10, 0.76), meadow * 0.45);
  b = mix(b, b * vec3(1.06, 1.0, 0.9), (1.0 - green) * 0.15);   // soil / paths slightly warmer
  { // verge: pale / sandy ortho pixels near asphalt (dry grass, trampled lots) -> mown grass; only a narrow shoulder (R) stays gravel
    vec4 rm = texture2D(tRoadMask, vec2((vWP.x - uMaskBox.x) / uMaskBox.z, 1.0 - (vWP.z - uMaskBox.y) / uMaskBox.w));
    float mxv = max(b.r, max(b.g, b.b)), mnv = min(b.r, min(b.g, b.b)); float satv = (mxv - mnv) / (mxv + 1e-3);
    float sandy = smoothstep(0.08, 0.16, satv) * smoothstep(0.22, 0.34, lum) * (1.0 - green) * (1.0 - smoothstep(0.62, 0.8, lum));
    float vg = rm.g * (1.0 - rm.r) * sandy;
    vec3 gcol = vec3(0.15, 0.20, 0.075) * (0.8 + 0.5 * tn(vWP.xz * 0.8)) * (0.8 + 0.4 * tn(vWP.xz * 3.0));
    b = mix(b, gcol * 1.9, vg * 0.85);
    green = max(green, vg * 0.9);
    lum = dot(b, vec3(0.2126, 0.7152, 0.0722));
  }
  { // pale gravel / verge pixels of the ortho (near-white) -> narrow grey-brown shoulder look, irregular via noise
    float mx0 = max(b.r, max(b.g, b.b)), mn0 = min(b.r, min(b.g, b.b)); float sat0 = (mx0 - mn0) / (mx0 + 1e-3);
    float gm = smoothstep(0.38, 0.6, lum) * (1.0 - green) * (1.0 - smoothstep(0.10, 0.2, sat0));
    gm *= 0.75 + 0.25 * tn(vWP.xz * 1.3);
    b = mix(b, vec3(lum) * vec3(1.0, 0.92, 0.8) * 0.6, gm * 0.8);
  }
  diffuseColor.rgb = b;
  #ifdef USE_TEX
  {
    // Photo detail up close: the ortho stays the base colour; grass / dirt / gravel textures (chosen by the ortho colour)
    // contribute their colour-ratio detail (texel / material mean), so the result keeps the ortho hue.
    float dT = length(vWP - cameraPosition);
    float fadeT = 1.0 - smoothstep(25.0, 110.0, dT);
    float mx = max(b.r, max(b.g, b.b)), mn = min(b.r, min(b.g, b.b));
    float sat = (mx - mn) / (mx + 1e-3);
    // default is grass (fields look pale / dry in the ortho); brown soil -> dirt, bright low-saturation grey -> gravel
    float wd = smoothstep(0.20, 0.34, sat) * (1.0 - green);
    float wr = (1.0 - wd) * (1.0 - green) * (1.0 - smoothstep(0.10, 0.2, sat)) * smoothstep(0.40, 0.62, lum);
    float wg = max(1.0 - wd - wr, 0.0);
    gW = vec4(wg, wd, wr, fadeT);
    vec2 p = vec2(vWP.x, -vWP.z);
    vec2 dx = dFdx(p), dy = dFdy(p);
    if (fadeT > 0.001) {
      vec3 rg = vec3(0.0), rd = vec3(0.0), rr = vec3(0.0), ga = vec3(0.0);
      if (wg > 0.01) {
        vec3 g1 = textureGrad(tGndA, vec3(p / uGTile[0], 0.0), dx / uGTile[0], dy / uGTile[0]).rgb;
        vec2 p2 = p * 0.2713 + vec2(0.37, 0.61);
        vec3 g2 = textureGrad(tGndA, vec3(p2 / uGTile[0], 0.0), dx * 0.2713 / uGTile[0], dy * 0.2713 / uGTile[0]).rgb;
        ga = sqrt(max(g1 * g2, vec3(1e-4)));  // geometric mean of the two scales: removes visible tiling, keeps the contrast
        rg = ga / uGMean[0];
      }
      if (wd > 0.01) rd = textureGrad(tGndA, vec3(p / uGTile[1] + 0.21, 1.0), dx / uGTile[1], dy / uGTile[1]).rgb / uGMean[1];
      if (wr > 0.01) rr = textureGrad(tGndA, vec3(p / uGTile[2] + 0.53, 2.0), dx / uGTile[2], dy / uGTile[2]).rgb / uGMean[2];
      vec3 ratio = (rg * wg + rd * wd + rr * wr) / max(wg + wd + wr, 1e-3);
      vec3 detail = mix(vec3(lumaG(ratio)), ratio, 0.6);
      detail = clamp(detail, 0.25, 2.4);
      float coarse = tn(vWP.xz*0.9)*0.5 + tn(vWP.xz*3.1)*0.3 + tn(vWP.xz*9.0)*0.2;
      float k = 0.9 + 0.2*coarse;
      vec3 outC = b * detail * k;
      // the ortho is dry / pale in places: pull grass areas towards the photo grass colour (mown, fresh green) close up
      outC = mix(outC, ga * 1.05 * k, wg * 0.55 * (1.0 - smoothstep(8.0, 90.0, dT)));
      diffuseColor.rgb = mix(b, outC, fadeT);
    }
  }
  #else
  float d = length(vWP - cameraPosition);
  float fade = 1.0 - smoothstep(10.0, 60.0, d);
  if (fade > 0.001) {
    vec2 p = vWP.xz;
    float coarse = tn(p*0.9)*0.5 + tn(p*3.1)*0.3 + tn(p*9.0)*0.2;            // 0.3-1 m patches
    float fineFade = 1.0 - smoothstep(4.0, 28.0, d);
    float blades = tn(vec2(p.x*70.0, p.y*22.0)) * 0.55 + tn(vec2(p.x*23.0, p.y*80.0)) * 0.45; // streaky grass
    float clover = tn(p*5.0 + 17.0);
    float grit = tn(p*45.0)*0.5 + tn(p*120.0)*0.5;                          // gravel / soil grain
    float fine = mix(grit, blades, green);
    float k = (0.74 + 0.52*coarse) * mix(1.0, 0.62 + 0.76*fine, fineFade);
    vec3 tint = mix(vec3(1.0), vec3(0.90, 1.10, 0.78), green * (coarse - 0.35));
    tint = mix(tint, tint * vec3(1.12, 1.06, 0.82), green * smoothstep(0.62, 0.9, clover) * 0.7);  // dry / yellow patches
    tint = mix(tint, vec3(1.08, 0.97, 0.84), (1.0 - green) * (coarse - 0.4));                       // soil variation
    diffuseColor.rgb = mix(b, b * k * tint, fade);
  }
  #endif
}
`;
const NORMAL_MAIN = /* glsl */`
#ifdef TEX_N
{
  if (gW.w > 0.001) {
    vec2 p = vec2(vWP.x, -vWP.z);
    vec2 dx = dFdx(p), dy = dFdy(p);
    vec2 nxy = vec2(0.0);
    if (gW.x > 0.01) nxy += (textureGrad(tGndN, vec3(p / uGTile[0], 0.0), dx / uGTile[0], dy / uGTile[0]).rg * 2.0 - 1.0) * gW.x;
    if (gW.y > 0.01) nxy += (textureGrad(tGndN, vec3(p / uGTile[1] + 0.21, 1.0), dx / uGTile[1], dy / uGTile[1]).rg * 2.0 - 1.0) * gW.y;
    if (gW.z > 0.01) nxy += (textureGrad(tGndN, vec3(p / uGTile[2] + 0.53, 2.0), dx / uGTile[2], dy / uGTile[2]).rg * 2.0 - 1.0) * gW.z;
    nxy /= max(gW.x + gW.y + gW.z, 1e-3);
    float nzz = sqrt(max(1.0 - dot(nxy, nxy), 0.1));
    vec3 gr = vec3(nxy.x, 0.0, -nxy.y) / nzz * 0.7 * (1.0 - smoothstep(10.0, 60.0, length(vWP - cameraPosition)));
    normal = normalize(normal + (viewMatrix * vec4(gr, 0.0)).xyz);
  }
}
#elif !defined(USE_TEX)
{
  float dn = length(vWP - cameraPosition);
  float fn = 1.0 - smoothstep(6.0, 40.0, dn);
  if (fn > 0.001) {
    vec2 p = vWP.xz; float e = 0.1;
    float h0 = relief(p), hx = relief(p + vec2(e, 0.0)), hz = relief(p + vec2(0.0, e));
    vec3 gr = vec3(h0 - hx, 0.0, h0 - hz) / e * 0.075 * fn;
    normal = normalize(normal + (viewMatrix * vec4(gr, 0.0)).xyz);
  }
}
#endif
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

export function buildTerrain(a: Assets, renderer: THREE.WebGLRenderer, q: Quality): THREE.Mesh {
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
  const meta = a.meta.terrain as Assets['meta']['terrain'] & { textures?: { low?: string; high?: { cols: number; rows: number; files: string[] } } };
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const mkTex = (img: TexImageSource) => {
    const t = new THREE.Texture(img);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return t;
  };
  const roadMask = buildRoadMask(a);
  const dummy = new THREE.DataTexture(new Uint8Array([90, 110, 70, 255]), 1, 1);
  dummy.colorSpace = THREE.SRGBColorSpace; dummy.needsUpdate = true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const uniforms: Record<string, { value: any }> = {
    tOrtho: { value: mkTex(a.ortho) },
    tRoadMask: { value: roadMask }, uMaskBox: { value: new THREE.Vector4(x0, z0, W, Hh) },
    tTile0: { value: dummy }, tTile1: { value: dummy }, tTile2: { value: dummy }, tTile3: { value: dummy },
  };
  const mat = new THREE.MeshLambertMaterial();
  const tex = getMaterials();
  mat.defines = {};
  if (tex) { mat.defines.USE_TEX = ''; if (tex.ground.nr) mat.defines.TEX_N = ''; }
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    if (tex) {
      sh.uniforms.tGndA = { value: tex.ground.a };
      if (tex.ground.nr) sh.uniforms.tGndN = { value: tex.ground.nr };
      sh.uniforms.uGTile = { value: layerTiles(tex.ground) };
      sh.uniforms.uGMean = { value: layerMeans(tex.ground) };
    }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec2 vTUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = transformed; vTUv = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;\n' + DETAIL_GLSL + SAMPLE_GLSL)
      .replace('#include <map_fragment>', 'diffuseColor *= orthoSample(vTUv);\n' + DETAIL_MAIN)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + NORMAL_MAIN);
  };
  mat.customProgramCacheKey = () => 'terrain-detail' + (mat.defines?.TILES !== undefined ? '-tiles' : '') + (tex ? (tex.ground.nr ? '-tn' : '-t') : '');
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  m.frustumCulled = false;

  // Optional v2 texture variants (meta.terrain.textures). Loaded here so assets.ts stays untouched.
  const loadImg = (file: string) => fetchRetry(a.base + file).then((r) => {
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    return r.blob();
  }).then((b) => createImageBitmap(b, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
  const t = meta.textures;
  let ready: Promise<void> = Promise.resolve();
  if (a.orthoTiles && a.orthoTiles.cols === 2 && a.orthoTiles.rows === 2 && a.orthoTiles.images.length === 4) {
    // assets.ts already fetched the tiles (HTMLImageElement, flipped by THREE.Texture's default flipY).
    a.orthoTiles.images.forEach((im, i) => { uniforms['tTile' + i].value = mkTex(im); });
    mat.defines = { ...mat.defines, TILES: '' };
    mat.needsUpdate = true;
  } else if (t && q.terrainTexture === 'low' && t.low) {
    // assets.ts already loaded textures.low as a.ortho (same rule as in assets.ts)
  } else if (t) {
    if (q.terrainTexture === 'high' && t.high && t.high.cols === 2 && t.high.rows === 2 && t.high.files.length === 4) {
      ready = Promise.all(t.high.files.map(loadImg)).then((imgs) => {
        imgs.forEach((im, i) => { uniforms['tTile' + i].value = mkTex(im); });
        uniforms.tOrtho.value.dispose();
        mat.defines = { ...mat.defines, TILES: '' };
        mat.needsUpdate = true;
      }).catch((e) => console.warn('terrain tiles failed, keeping the single ortho:', e));
    } else if (q.terrainTexture === 'low' && t.low) {
      ready = loadImg(t.low).then((im) => {
        uniforms.tOrtho.value.dispose();
        uniforms.tOrtho.value = mkTex(im);
      }).catch((e) => console.warn('low terrain texture failed, keeping the single ortho:', e));
    }
  }
  m.userData.ready = ready;
  m.userData.uniforms = uniforms;   // dev: window.__g.scene terrain mesh
  return m;
}
