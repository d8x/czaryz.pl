import { buildJunctions, roadWidth, isAsphalt } from './junction';
import * as THREE from 'three';
import type { Assets } from './assets';
import type { Quality } from './quality';
import { wind, mulberry32 } from './gfx';
import { getMaterials } from './materials';

/**
 * Instanced grass tufts around the player. One draw call. Instances live on a world-fixed jittered lattice that wraps
 * around the camera (toroidal), so recentring never pops. A mask texture (ortho colour + grass density) decides where
 * tufts grow: green ortho only, never on roads, building footprints (+margin) or tree crowns.
 */
export function buildGrass(a: Assets, q: Quality, stride: number): THREE.Mesh | null {
  const fol = getMaterials()?.foliage;
  if (!q.grass || q.grassRadius <= 0 || !fol) return null;
  const { cols, rows, cell, x0, z0 } = a.meta.terrain;
  const W = (cols - 1) * cell, H = (rows - 1) * cell;

  // ---- mask: rgb = ortho colour, a = grass density ----
  const MPM = 1 / 0.75;                                   // mask pixels per metre
  const mw = Math.ceil(W * MPM), mh = Math.ceil(H * MPM);
  const cv = document.createElement('canvas');
  cv.width = mw; cv.height = mh;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(a.ortho, 0, 0, mw, mh);
  const px = ctx.getImageData(0, 0, mw, mh).data;

  const cvx = document.createElement('canvas');          // exclusion layer: white = blocked
  cvx.width = mw; cvx.height = mh;
  const cx = cvx.getContext('2d', { willReadFrequently: true })!;
  cx.fillStyle = '#000'; cx.fillRect(0, 0, mw, mh);
  const X = (x: number) => (x - x0) * MPM, Z = (z: number) => (z - z0) * MPM;
  cx.strokeStyle = '#fff'; cx.fillStyle = '#fff'; cx.lineCap = 'round'; cx.lineJoin = 'round';
  const J = buildJunctions(a.roads);
  const junctionPath = (j: { verts: { x: number; z: number }[] }) => {
    cx.beginPath();
    j.verts.forEach((v, i) => (i ? cx.lineTo(X(v.x), Z(v.z)) : cx.moveTo(X(v.x), Z(v.z))));
    cx.closePath();
  };
  for (const r of a.roads) {
    cx.lineWidth = (roadWidth(r) + 1.4) * MPM;
    cx.beginPath();
    r.pts.forEach((p, i) => (i ? cx.lineTo(X(p[0]), Z(p[2])) : cx.moveTo(X(p[0]), Z(p[2]))));
    cx.stroke();
  }
  cx.lineWidth = 1.4 * MPM;
  for (const j of J.junctions) { junctionPath(j); cx.fill(); cx.stroke(); }
  cx.lineWidth = 2.4 * MPM;
  for (const b of a.buildings) {
    if (b.footprint.length < 3) continue;
    cx.beginPath();
    b.footprint.forEach((p, i) => (i ? cx.lineTo(X(p[0]), Z(p[1])) : cx.moveTo(X(p[0]), Z(p[1]))));
    cx.closePath(); cx.fill(); cx.stroke();
  }
  const tr = a.trees, nt = Math.floor(tr.length / stride);
  for (let i = 0; i < nt; i++) {
    cx.beginPath();
    cx.arc(X(tr[i * stride]), Z(tr[i * stride + 2]), Math.max(tr[i * stride + 4] * 0.85, 0.8) * MPM, 0, Math.PI * 2);
    cx.fill();
  }
  const blocked = cx.getImageData(0, 0, mw, mh).data;
  // verge layer: soft band around roads (long grass + wildflowers grow here)
  cx.fillStyle = '#000'; cx.fillRect(0, 0, mw, mh);
  cx.filter = `blur(${Math.round(2.5 * MPM)}px)`;
  cx.strokeStyle = '#fff'; cx.fillStyle = '#fff';
  for (const r of a.roads) {
    cx.lineWidth = (roadWidth(r) + (isAsphalt(r) ? 8 : 4)) * MPM;
    cx.beginPath();
    r.pts.forEach((p, i) => (i ? cx.lineTo(X(p[0]), Z(p[2])) : cx.moveTo(X(p[0]), Z(p[2]))));
    cx.stroke();
  }
  cx.lineWidth = 8 * MPM;
  for (const j of J.junctions) { junctionPath(j); cx.fill(); cx.stroke(); }
  cx.filter = 'none';
  const vg = cx.getImageData(0, 0, mw, mh).data;

  const data = new Uint8Array(mw * mh * 4), verge = new Uint8Array(mw * mh);
  for (let i = 0; i < mw * mh; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const greenness = g - Math.max(r * 0.98, b * 1.04);   // green dominates (fields, lawns), not grey roofs/soil
    let d = Math.min(Math.max((greenness + 8) / 16, 0), 1);
    if (g > 205) d = 0;                                   // very bright: roofs/concrete/sun glare
    d *= 1 - Math.min(blocked[i * 4] / 200, 1);
    let rr = r, gg = g, bb = b;
    {  // sandy / dry ortho pixels in the verge band beside asphalt are mown grass in reality (photo): grow tufts there too, green-tinted
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = (mx - mn) / (mx + 1);
      const sandy = sat > 0.09 && mx > 95 && mx < 215 && greenness < 3 ? 1 : 0;
      const vv = Math.min(vg[i * 4] / 160, 1) * (1 - Math.min(blocked[i * 4] / 200, 1)) * sandy;
      if (vv > 0) { d = Math.max(d, 0.9 * vv); rr = r + (96 - r) * vv * 0.6; gg = g + (108 - g) * vv * 0.6; bb = b + (58 - b) * vv * 0.6; }
    }
    data[i * 4] = rr; data[i * 4 + 1] = gg; data[i * 4 + 2] = bb;
    data[i * 4 + 3] = Math.round(d * 255);
    verge[i] = vg[i * 4];
  }
  const mask = new THREE.DataTexture(data, mw, mh, THREE.RGBAFormat, THREE.UnsignedByteType);
  mask.colorSpace = THREE.NoColorSpace;                  // decoded manually in the shader
  mask.magFilter = THREE.LinearFilter; mask.minFilter = THREE.LinearFilter;
  mask.generateMipmaps = false;
  mask.needsUpdate = true;

  const vTex = new THREE.DataTexture(verge, mw, mh, THREE.RedFormat, THREE.UnsignedByteType);
  vTex.magFilter = vTex.minFilter = THREE.LinearFilter; vTex.generateMipmaps = false; vTex.needsUpdate = true;

  const hTex = new THREE.DataTexture(a.heights, cols, rows, THREE.RedFormat, THREE.FloatType);
  hTex.minFilter = hTex.magFilter = THREE.NearestFilter;
  hTex.needsUpdate = true;

  // ---- geometry: three crossed alpha quads (x -0.5..0.5, y 0..1) textured from the atlas ----
  const tp: number[] = [], tu: number[] = [];
  const quads = [0, Math.PI / 3, 2 * Math.PI / 3];
  for (const ang of quads) {
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const P = [[-0.5, 0], [0.5, 0], [-0.5, 1], [0.5, 1]];
    for (const k of [0, 1, 2, 1, 3, 2]) tp.push(P[k][0] * dx, P[k][1], P[k][0] * dz), tu.push(P[k][0] + 0.5, P[k][1]);
  }
  const ig = new THREE.InstancedBufferGeometry();
  ig.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
  ig.setAttribute('uv', new THREE.Float32BufferAttribute(tu, 2));

  const R = q.grassRadius, S = 2 * R;
  const CELLG = q.level === 'high' ? 0.3 : 0.4;   // lattice spacing; instances thin out and grow toward the radius
  const n1 = Math.ceil(S / CELLG);
  const count = n1 * n1;
  const off = new Float32Array(count * 4);
  const r2 = mulberry32(4242);
  for (let i = 0; i < n1; i++) {
    for (let j = 0; j < n1; j++) {
      const k = (i * n1 + j) * 4;
      off[k] = (i + r2()) * CELLG; off[k + 1] = (j + r2()) * CELLG; off[k + 2] = r2(); off[k + 3] = r2();
    }
  }
  ig.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4));
  ig.instanceCount = count;

  const uniforms = {
    ...THREE.UniformsLib.fog,
    uTime: wind,
    uCenter: { value: new THREE.Vector2() },
    uSize: { value: n1 * CELLG },
    uRadius: { value: R },
    uMask: { value: mask },
    uVerge: { value: vTex },
    uHeight: { value: hTex },
    uTex: { value: fol },
    uGeom: { value: new THREE.Vector4(x0, z0, W, H) },
    uGrid: { value: new THREE.Vector3(cols, rows, cell) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, fog: true, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      uniform float uTime, uSize, uRadius; uniform vec2 uCenter; uniform sampler2D uMask, uVerge, uHeight; uniform vec4 uGeom; uniform vec3 uGrid;
      attribute vec4 aOff;
      varying vec3 vCol; varying vec2 vUv; varying float vFlower;
      #include <fog_pars_vertex>
      float hgt(vec2 p){
        vec2 g = clamp((p - uGeom.xy) / uGrid.z, vec2(0.0), vec2(uGrid.x - 1.001, uGrid.y - 1.001));
        ivec2 c = ivec2(floor(g)); vec2 f = fract(g);
        float h00 = texelFetch(uHeight, c, 0).r, h10 = texelFetch(uHeight, c + ivec2(1,0), 0).r;
        float h01 = texelFetch(uHeight, c + ivec2(0,1), 0).r, h11 = texelFetch(uHeight, c + ivec2(1,1), 0).r;
        return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
      }
      float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1,0)), f.x), mix(h2(i + vec2(0,1)), h2(i + vec2(1,1)), f.x), f.y); }
      void main(){
        vec2 org = uCenter - 0.5 * uSize;
        vec2 wxz = org + mod(aOff.xy - org, uSize);
        float dist = length(wxz - uCenter);
        vec2 muv = (wxz - uGeom.xy) / uGeom.zw;
        vec4 m = texture2D(uMask, muv);
        float verge = texture2D(uVerge, muv).r;
        float dens = m.a;
        float fadeD = 1.0 - smoothstep(uRadius * 0.7, uRadius, dist);
        float thin = mix(1.0, 0.45, smoothstep(uRadius * 0.25, uRadius * 0.9, dist));    // sparser (but bigger clumps) further out
        float alive = step(aOff.z * 0.92 + 0.04, dens * thin) * step(0.02, fadeD);
        // wildflowers: irregular patches from value noise (a few metres across), thinning out at the patch edge
        float pch = vn(wxz * 0.17) * 0.6 + vn(wxz * 0.55 + 9.0) * 0.4;
        float pe = smoothstep(0.44, 0.62, pch);
        bool flower = aOff.w > mix(1.0, 0.8, pe) && verge > 0.2 && dens > 0.5 && dist < uRadius * 0.75;
        if (alive < 0.5 && !flower) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vUv = vec2(0.0); vFlower = 0.0; return; }
        float rnd = fract(aOff.z * 37.0 + aOff.w * 11.0);
        float hh = (0.12 + 0.14 * rnd) * (1.0 + 1.5 * verge * (0.4 + 0.6 * fract(aOff.w * 53.0))) * (0.55 + 0.45 * dens);
        float ww = (0.34 + 0.22 * rnd) * (1.0 + 0.5 * smoothstep(uRadius * 0.3, uRadius, dist));
        if (flower) { hh = 0.2 + 0.2 * rnd; ww = 0.2 + 0.08 * rnd; }
        hh *= fadeD; ww *= mix(0.6, 1.0, fadeD);
        float yaw = aOff.w * 6.2832 + aOff.z * 3.0;
        float cs = cos(yaw), sn = sin(yaw);
        vec3 lp = position;
        vec2 xz = vec2(lp.x * cs - lp.z * sn, lp.x * sn + lp.z * cs) * ww;
        float t = lp.y;
        float bend = sin(uTime * 1.9 + wxz.x * 0.8 + wxz.y * 0.55) * 0.55 + sin(uTime * 2.7 + wxz.y * 1.4) * 0.3
                   + 0.5 * sin(uTime * 0.6 + wxz.x * 0.11);
        xz += vec2(bend * 0.06, bend * 0.04) * t * t * hh * 2.5;
        vec3 wp = vec3(wxz.x + xz.x, hgt(wxz) - 0.02 + t * hh, wxz.y + xz.y);
        // colour: ortho tint graded greener, blended toward the plain terrain colour with distance
        vec3 o = pow(m.rgb, vec3(2.2));
        float lum = dot(o, vec3(0.2126, 0.7152, 0.0722));
        o = mix(vec3(lum), o, 1.1) * vec3(0.98, 1.12, 0.78) * 1.25;
        o = max(o, vec3(0.03, 0.06, 0.012));
        vCol = o * (0.85 + 0.3 * rnd);
        vFlower = flower ? 1.0 : 0.0;
        // flower tufts: patch-dominant colour window (daisy / buttercup / clover), 30% random, mirrored at random
        float win = floor(mix(vn(wxz * 0.11 + 31.0) * 2.999, fract(aOff.z * 91.0) * 2.999, step(0.7, fract(aOff.w * 17.0))));
        float fu = fract(aOff.z * 53.0) < 0.5 ? uv.x : 1.0 - uv.x;
        vUv = flower ? vec2(0.5 + 0.25 * (win + 0.03 + fu * 0.94) / 3.0, 0.5 * (0.004 + uv.y * 0.992))
                     : vec2(0.25 + 0.25 * (0.004 + uv.x * 0.992), 0.5 * (0.004 + uv.y * 0.992));
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uTex;
      varying vec3 vCol; varying vec2 vUv; varying float vFlower;
      #include <fog_pars_fragment>
      void main(){
        vec4 tx = texture2D(uTex, vUv);
        vec2 uvp = vUv * vec2(2048.0, 1024.0);
        float lod = 0.5 * log2(max(max(dot(dFdx(uvp), dFdx(uvp)), dot(dFdy(uvp), dFdy(uvp))), 1e-4));
        if (tx.a < clamp(0.5 - 0.07 * max(lod, 0.0), 0.15, 0.5)) discard;
        float lum = dot(tx.rgb, vec3(0.3, 0.59, 0.11));
        vec3 c = vFlower > 0.5 ? tx.rgb * 1.7 : vCol * vec3(0.8, 1.0, 0.62) * (0.35 + lum * 5.0);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(ig, mat);
  mesh.frustumCulled = false;
  mesh.userData.noAO = true;
  mesh.userData.gfxUpdate = (c: THREE.Vector3) => { uniforms.uCenter.value.set(c.x, c.z); };
  return mesh;
}
