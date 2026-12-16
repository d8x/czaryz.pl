import * as THREE from 'three';
import type { Road } from './assets';
import type { Heightmap } from './terrain';
import type { Quality } from './quality';
import { getMaterials, layerTiles, layerMeans } from './materials';
import { buildJunctions, roadWidth } from './junction';

function noiseTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(128, 128);
  for (let i = 0; i < 128 * 128; i++) {
    const v = 200 + Math.random() * 55 - (Math.random() < 0.04 ? 60 : 0);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const COLORS: Record<string, THREE.Color> = {
  asphalt: new THREE.Color(0x8c8f93),   // worn mid grey, slightly cool to offset the warm sun (the street-level photo shows worn pale asphalt)
  track: new THREE.Color(0x8a6e4b),
  path: new THREE.Color(0x9a8260),
};

export function buildRoads(roads: Road[], hm: Heightmap, q: Quality): THREE.Group {
  const pos: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [], cross: number[] = [], dirt: number[] = [], surf: number[] = [];
  const tex = getMaterials();
  const J = buildJunctions(roads);
  roads = J.roads;
  for (const r of roads) {
    const pts = r.pts;
    if (pts.length < 2) continue;
    const isDirt = r.type === 'track' || r.type === 'path' || r.type === 'footway' || r.type === 'service';
    // surface from roads.json (`surface`) when present, otherwise from the road type; ground texture layer: 1 dirt, 2 gravel, 3 asphalt
    const surface = r.surface === 'asphalt' || r.surface === 'gravel' || r.surface === 'dirt' ? r.surface : isDirt ? 'dirt' : 'asphalt';
    const layer = surface === 'asphalt' ? 3 : surface === 'gravel' ? 2 : 1;
    const c = isDirt ? (r.type === 'track' ? COLORS.track : COLORS.path) : COLORS.asphalt;
    const rw = roadWidth(r), hw = rw / 2;
    const base = pos.length / 3;
    let along = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, pts.length - 1)];
      let tx = b[0] - a[0], tz = b[2] - a[2];
      const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      const nx = -tz, nz = tx;
      if (i > 0) along += Math.hypot(p[0] - pts[i - 1][0], p[2] - pts[i - 1][2]);
      for (const s of [-1, 1]) {
        const x = p[0] + nx * hw * s, z = p[2] + nz * hw * s;
        pos.push(x, hm.at(x, z) + 0.14, z);
        col.push(c.r, c.g, c.b);
        uv.push(along / 4, (s + 1) * 0.5 * (rw / 4));
        cross.push(s); dirt.push(surface === 'dirt' ? 1 : 0); surf.push(layer);
      }
      if (i > 0) {
        const j = base + (i - 1) * 2;
        idx.push(j, j + 2, j + 1, j + 1, j + 2, j + 3);
      }
    }
  }
  // junction patches: a fan from the centre to the outline (arm mouths + fillets) that shares the exact mouth vertices with the trimmed strips
  {
    const ac = COLORS.asphalt;
    const push = (x: number, z: number, cr: number) => {
      pos.push(x, hm.at(x, z) + 0.14, z); col.push(ac.r, ac.g, ac.b); uv.push(x / 4, z / 4);
      cross.push(cr); dirt.push(-1); surf.push(3);
      return pos.length / 3 - 1;
    };
    for (const j of J.junctions) {
      const c0 = push(j.cx, j.cz, 0);
      const ids = j.verts.map((v) => push(v.x, v.z, v.c));
      for (let k = 0; k < ids.length; k++) idx.push(c0, ids[k], ids[(k + 1) % ids.length]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aCross', new THREE.Float32BufferAttribute(cross, 1));
  g.setAttribute('aDirt', new THREE.Float32BufferAttribute(dirt, 1));
  g.setAttribute('aSurf', new THREE.Float32BufferAttribute(surf, 1));
  // make every triangle wind counter-clockwise seen from above, then use straight-up normals
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const cy = (pos[b + 2] - pos[a + 2]) * (pos[c] - pos[a]) - (pos[b] - pos[a]) * (pos[c + 2] - pos[a + 2]);
    if (cy < 0) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  }
  g.setIndex(idx);
  const up = new Float32Array(pos.length / 3 * 3);
  for (let i = 1; i < up.length; i += 3) up[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(up, 3));
  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true, map: noiseTexture(), side: THREE.FrontSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  mat.transparent = true;
  mat.depthWrite = false;
  const detail = q.level !== 'low';
  if (tex) { mat.defines = { USE_TEX: '' }; if (tex.ground.nr) mat.defines.TEX_N = ''; }
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCross; attribute float aDirt; attribute float aSurf; varying float vCross; varying float vDirt; varying float vSurf; varying vec3 vRW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCross = aCross; vDirt = aDirt; vSurf = aSurf; vRW = transformed;');
    if (tex) {
      sh.uniforms.tGndA = { value: tex.ground.a };
      if (tex.ground.nr) sh.uniforms.tGndN = { value: tex.ground.nr };
      sh.uniforms.uGTile = { value: layerTiles(tex.ground) };
      sh.uniforms.uGMean = { value: layerMeans(tex.ground) };
    }
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vCross; varying float vDirt; varying float vSurf; varying vec3 vRW;
#ifdef USE_TEX
uniform highp sampler2DArray tGndA;
#ifdef TEX_N
uniform highp sampler2DArray tGndN;
#endif
uniform float uGTile[4];
uniform vec3 uGMean[4];
#endif
float rh(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float rn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(rh(i),rh(i+vec2(1,0)),f.x), mix(rh(i+vec2(0,1)),rh(i+vec2(1,1)),f.x), f.y); }
// thin meandering crack lines: zero-crossings of low-frequency noise, masked into sparse regions
float cracks(vec2 p){
  float a = abs(rn(p*1.7) - 0.5), b = abs(rn(p*3.3 + 9.0) - 0.5);
  float line = 1.0 - smoothstep(0.0, 0.009, min(a, b*1.2));
  float region = smoothstep(0.7, 0.9, rn(p*0.23 + 3.0));
  return line * region;
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      #ifdef TEX_N
      {
        int sn = int(vSurf + 0.5);
        vec2 tp = vec2(vRW.x, -vRW.z);
        float tl = uGTile[sn];
        vec2 nxy = texture(tGndN, vec3(tp / tl, float(sn))).rg * 2.0 - 1.0;
        float nzz = sqrt(max(1.0 - dot(nxy, nxy), 0.1));
        float nf = 1.0 - smoothstep(12.0, 70.0, length(vRW - cameraPosition));
        vec3 gr = vec3(nxy.x, 0.0, -nxy.y) / nzz * 0.8 * nf;
        normal = normalize(normal + (viewMatrix * vec4(gr, 0.0)).xyz);
      }
      #endif`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        float c = abs(vCross);
        #ifdef USE_TEX
        {
          int sl = int(vSurf + 0.5);
          vec2 tp = vec2(vRW.x, -vRW.z);
          float tl = uGTile[sl];
          vec3 a1 = texture(tGndA, vec3(tp / tl, float(sl))).rgb;
          vec3 a2 = texture(tGndA, vec3(tp * 0.31 / tl + 0.43, float(sl))).rgb;   // second, larger scale against visible tiling
          if (sl == 3) {   // worn warm-grey asphalt: only the texture's relative variation is used, the base is a fixed pale grey
            vec3 rt = sqrt(a1 * a2) / uGMean[3]; float rl = dot(rt, vec3(0.333));
            diffuseColor.rgb = vec3(0.285, 0.30, 0.32) * clamp(mix(vec3(rl), rt, 0.08), 0.6, 1.4);
          } else diffuseColor.rgb = sqrt(a1 * a2);
          if (sl == 2) { float lm = dot(diffuseColor.rgb, vec3(0.33)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lm) * vec3(1.05, 0.97, 0.86), 0.55) * 0.58; } // grey-brown gravel, not near-white
        }
        #endif
        float edge = smoothstep(0.65, 0.97, c);
        diffuseColor.a *= 1.0 - smoothstep(0.80 + 0.12 * rn(vRW.xz * 1.7), 1.0, c);        // irregular blend into the ortho/grass
        vec2 wp = vRW.xz;
        float dd = length(vRW - cameraPosition);
        float near = 1.0 - smoothstep(15.0, 70.0, dd);
        if (vDirt > 0.5) {
          float rut = smoothstep(0.17, 0.0, abs(c - 0.42));        // two wheel ruts
          float mid = smoothstep(0.3, 0.0, c);                     // grassy centre strip
          float soil = rn(wp*3.0)*0.5 + rn(wp*13.0)*0.3 + rn(wp*41.0)*0.2;
          diffuseColor.rgb *= (0.8 + 0.4*soil) * (1.0 - 0.38*rut);
          vec3 grassC = diffuseColor.rgb*vec3(0.70,1.0,0.50);
          float grassy = mid * (1.0-rut) * (0.55 + 0.45*rn(wp*7.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, grassC, 0.6*grassy);
          // stones in the ruts
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30,0.27,0.23), step(0.86, rn(wp*60.0)) * rut * 0.5 * near);
          diffuseColor.rgb *= 1.0 - 0.1*edge;
        } else {
          float g = rn(wp*14.0)*0.5 + rn(wp*55.0)*0.5;               // aggregate grain
          float pch = rn(floor(wp*0.45)*0.37 + 11.0);
          float isPatch = step(0.84, pch);                           // darker re-surfaced patches with sharp edges
          vec2 pf = fract(wp*0.45);
          float patchEdge = isPatch * (1.0 - smoothstep(0.0, 0.03, min(min(pf.x, 1.0-pf.x), min(pf.y, 1.0-pf.y))));
          float strip = step(-0.5, vDirt);                              // 0 on junction patches (their edge fade is radial)
          float tyre = (smoothstep(0.09, 0.0, abs(c - 0.24)) + smoothstep(0.09, 0.0, abs(c - 0.76))) * (0.4 + 0.6*rn(wp*vec2(0.35, 0.35))) * strip;
          float wear = 0.05*smoothstep(0.08, 0.0, c)*strip - 0.07*tyre + 0.14*(rn(vec2(wp.x*0.07, wp.y*0.07)) - 0.5);
          float k = (0.86 + 0.28*g) * (1.0 - 0.22*edge + wear);
          k *= mix(1.0, 0.87, isPatch) * (1.0 - 0.15*patchEdge);
          ${detail ? 'k *= 1.0 - 0.38 * cracks(wp) * near;' : ''}
          // crumbling edge + gravel shoulder
          float crumb = smoothstep(0.78, 0.9, c) * (0.5 + 0.5*rn(wp*9.0));
          diffuseColor.rgb = mix(diffuseColor.rgb * k, vec3(0.42,0.39,0.34) * (0.8+0.4*g), crumb*0.6);
        }
      }`);
  };
  mat.customProgramCacheKey = () => 'road' + (tex ? (tex.ground.nr ? '-tn' : '-t') : '');
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 1;
  m.receiveShadow = true;
  m.frustumCulled = false;
  const grp = new THREE.Group();
  grp.add(m);
  grp.add(buildMarkings(hm));
  return grp;
}

// Worn white paint at the crossroads, from the 2024 orthophoto (world x/z, metres; x east, z south). Each stroke: [x0, z0, x1, z1, width].
//  - stop / give-way bar across the E mouth: bright 4.4 m bar at x 71-75.5, z -5.7..-5.3 with a short return at x 71.6 (ortho px 370-440 / 350-365 of the 8 px/m crop)
//  - oblique bar and long diagonal in the middle: the sides of the give-way triangle seen in the ground photo, ortho (385-430, 285-300) and (330-370, 240-295)
//  - dashed transverse row at z -11.2..-9.9, x 64-68.5: visible as a row of short ticks in the orthophoto, left of the junction centre
// Nothing else is painted: no centre lines or edge lines are visible on the ortho or in the photo on the arms.
const MARKINGS: [number, number, number, number, number][] = [
  [71.1, -5.7, 75.5, -5.3, 0.42],
  [71.6, -7.7, 71.7, -6.2, 0.32],
  [72.2, -9.4, 74.8, -10.2, 0.38],
  [68.6, -9.6, 71.1, -13.0, 0.30],
  ...[0, 1, 2, 3, 4, 5].map((k): [number, number, number, number, number] => [64.2 + k * 0.85, -9.9, 64.45 + k * 0.85, -11.2, 0.32]),
];

function buildMarkings(hm: Heightmap): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(128, 128);
  for (let i = 0; i < 128 * 128; i++) {
    const x = i % 128, y = (i / 128) | 0;
    const n = Math.sin(x * 0.31) * Math.cos(y * 0.27) * 0.5 + 0.5;
    const hole = Math.random() < 0.10 || n > 0.88 ? 1 : 0;      // paint chipped off and scuffed by tyres
    img.data[i * 4] = 238; img.data[i * 4 + 1] = 235; img.data[i * 4 + 2] = 226;
    img.data[i * 4 + 3] = hole ? 40 : Math.round(150 + 85 * Math.random() - 40 * n);
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (const [x0, z0, x1, z1, w] of MARKINGS) {
    const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz), nx = -dz / l * w / 2, nz = dx / l * w / 2;
    const base = pos.length / 3;
    for (const [x, z] of [[x0 - nx, z0 - nz], [x0 + nx, z0 + nz], [x1 - nx, z1 - nz], [x1 + nx, z1 + nz]]) {
      pos.push(x, hm.at(x, z) + 0.17, z); uv.push(x * 0.9, z * 0.9);
    }
    idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const up = new Float32Array(pos.length);
  for (let i = 1; i < up.length; i += 3) up[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(up, 3));
  for (let i = 0; i < idx.length; i += 3) {   // counter-clockwise seen from above
    const a = idx[i] * 3, b = idx[i + 1] * 3, cc = idx[i + 2] * 3;
    if ((pos[b + 2] - pos[a + 2]) * (pos[cc] - pos[a]) - (pos[b] - pos[a]) * (pos[cc + 2] - pos[a + 2]) < 0) { const k = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = k; }
  }
  g.setIndex(idx);
  const mat = new THREE.MeshLambertMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  mat.color.setScalar(0.85);
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 2;
  m.frustumCulled = false;
  return m;
}
