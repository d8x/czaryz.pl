import type { Quality } from './quality';
import * as THREE from 'three';
import type { Road } from './assets';
import type { Heightmap } from './terrain';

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
  asphalt: new THREE.Color(0x6d6f72),
  track: new THREE.Color(0x8a6e4b),
  path: new THREE.Color(0x9a8260),
};

export function buildRoads(roads: Road[], hm: Heightmap, _q?: Quality): THREE.Mesh {
  const pos: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [], cross: number[] = [], dirt: number[] = [];
  for (const r of roads) {
    const pts = r.pts;
    if (pts.length < 2) continue;
    const isDirt = r.type === 'track' || r.type === 'path' || r.type === 'footway' || r.type === 'service';
    const c = isDirt ? (r.type === 'track' ? COLORS.track : COLORS.path) : COLORS.asphalt;
    const hw = r.width / 2;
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
        pos.push(x, hm.at(x, z) + 0.05, z);
        col.push(c.r, c.g, c.b);
        uv.push(along / 4, (s + 1) * 0.5 * (r.width / 4));
        cross.push(s); dirt.push(r.type === 'track' || r.type === 'path' ? 1 : 0);
      }
      if (i > 0) {
        const j = base + (i - 1) * 2;
        idx.push(j, j + 2, j + 1, j + 1, j + 2, j + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aCross', new THREE.Float32BufferAttribute(cross, 1));
  g.setAttribute('aDirt', new THREE.Float32BufferAttribute(dirt, 1));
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
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCross; attribute float aDirt; varying float vCross; varying float vDirt;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCross = aCross; vDirt = aDirt;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCross; varying float vDirt;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        float c = abs(vCross);
        float edge = smoothstep(0.65, 0.97, c);
        diffuseColor.a *= 1.0 - smoothstep(0.86, 1.0, c);        // blend into the ortho
        if (vDirt > 0.5) {
          float rut = smoothstep(0.17, 0.0, abs(c - 0.42));        // two wheel ruts
          float mid = smoothstep(0.3, 0.0, c);                     // grassy centre strip
          diffuseColor.rgb *= 1.0 - 0.38*rut;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb*vec3(0.75,0.95,0.55), 0.45*mid*(1.0-rut));
          diffuseColor.rgb *= 1.0 - 0.1*edge;
        } else {
          diffuseColor.rgb *= 1.0 - 0.22*edge + 0.06*smoothstep(0.08, 0.0, abs(c - 0.0)); // darker verge, faint centre wear
        }
      }`);
  };
  mat.customProgramCacheKey = () => 'road';
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 1;
  m.receiveShadow = true;
  m.frustumCulled = false;
  return m;
}
