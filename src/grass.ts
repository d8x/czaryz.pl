import * as THREE from 'three';
import type { Assets } from './assets';
import type { Quality } from './quality';
import { wind, mulberry32 } from './gfx';

/**
 * Instanced grass tufts around the player. One draw call. Instances live on a world-fixed jittered lattice that wraps
 * around the camera (toroidal), so recentring never pops. A mask texture (ortho colour + grass density) decides where
 * tufts grow: green ortho only, never on roads, building footprints (+margin) or tree crowns.
 */
export function buildGrass(a: Assets, q: Quality, stride: number): THREE.Mesh | null {
  if (!q.grass || q.grassRadius <= 0) return null;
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
  for (const r of a.roads) {
    cx.lineWidth = (r.width + 1.4) * MPM;
    cx.beginPath();
    r.pts.forEach((p, i) => (i ? cx.lineTo(X(p[0]), Z(p[2])) : cx.moveTo(X(p[0]), Z(p[2]))));
    cx.stroke();
  }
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

  const data = new Uint8Array(mw * mh * 4);
  for (let i = 0; i < mw * mh; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const greenness = g - Math.max(r * 0.98, b * 1.04);   // green dominates (fields, lawns), not grey roofs/soil
    let d = Math.min(Math.max((greenness + 5) / 16, 0), 1);
    if (g > 205) d = 0;                                   // very bright: roofs/concrete/sun glare
    d *= 1 - Math.min(blocked[i * 4] / 200, 1);
    data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b;
    data[i * 4 + 3] = Math.round(d * 255);
  }
  const mask = new THREE.DataTexture(data, mw, mh, THREE.RGBAFormat, THREE.UnsignedByteType);
  mask.colorSpace = THREE.NoColorSpace;                  // decoded manually in the shader
  mask.magFilter = THREE.LinearFilter; mask.minFilter = THREE.LinearFilter;
  mask.generateMipmaps = false;
  mask.needsUpdate = true;

  const hTex = new THREE.DataTexture(a.heights, cols, rows, THREE.RedFormat, THREE.FloatType);
  hTex.minFilter = hTex.magFilter = THREE.NearestFilter;
  hTex.needsUpdate = true;

  // ---- geometry: a tuft of 3 bent blades ----
  const rnd = mulberry32(99);
  const tp: number[] = [];                               // x, y(0..1 height param), z
  for (let b = 0; b < 4; b++) {
    const ang = (b / 4) * Math.PI + rnd() * 0.5;
    const lean = 0.04 + rnd() * 0.09;
    const wd = 0.034 + rnd() * 0.012;
    const ox = (rnd() - 0.5) * 0.06, oz = (rnd() - 0.5) * 0.06;
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const lx = -dz * lean, lz = dx * lean;
    // blade as two stacked triangles-quads: base quad -> mid -> tip
    const seg = [
      [-wd, 0, 0], [wd, 0, 0], [-wd * 0.8, 0.5, 0.5], [wd * 0.8, 0.5, 0.5], [0, 1, 1],
    ];
    const P = seg.map(([w, y, t]) => [ox + dx * w + lx * t, y, oz + dz * w + lz * t]);
    tp.push(...P[0], ...P[1], ...P[2], ...P[1], ...P[3], ...P[2], ...P[2], ...P[3], ...P[4]);
  }
  const ig = new THREE.InstancedBufferGeometry();
  ig.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));

  const R = q.grassRadius, S = 2 * R;
  const CELLG = q.level === 'high' ? 0.4 : 0.5;   // lattice spacing: denser near the player (instances fade out toward the radius)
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
    uHeight: { value: hTex },
    uGeom: { value: new THREE.Vector4(x0, z0, W, H) },
    uGrid: { value: new THREE.Vector3(cols, rows, cell) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, fog: true, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      uniform float uTime, uSize, uRadius; uniform vec2 uCenter; uniform sampler2D uMask, uHeight; uniform vec4 uGeom; uniform vec3 uGrid;
      attribute vec4 aOff;
      varying vec3 vCol; varying float vT;
      #include <fog_pars_vertex>
      float hgt(vec2 p){
        vec2 g = clamp((p - uGeom.xy) / uGrid.z, vec2(0.0), vec2(uGrid.x - 1.001, uGrid.y - 1.001));
        ivec2 c = ivec2(floor(g)); vec2 f = fract(g);
        float h00 = texelFetch(uHeight, c, 0).r, h10 = texelFetch(uHeight, c + ivec2(1,0), 0).r;
        float h01 = texelFetch(uHeight, c + ivec2(0,1), 0).r, h11 = texelFetch(uHeight, c + ivec2(1,1), 0).r;
        return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
      }
      void main(){
        vec2 org = uCenter - 0.5 * uSize;
        vec2 wxz = org + mod(aOff.xy - org, uSize);
        float dist = length(wxz - uCenter);
        vec4 m = texture2D(uMask, (wxz - uGeom.xy) / uGeom.zw);
        float dens = m.a;
        float fadeD = 1.0 - smoothstep(uRadius * 0.65, uRadius, dist);
        float alive = step(aOff.z * 0.9 + 0.05, dens) * step(0.02, fadeD);
        if (alive < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vT = 0.0; return; }
        float hh = (0.14 + 0.2 * aOff.w) * (0.6 + 0.4 * dens) * fadeD;
        float yaw = aOff.w * 6.2832 + aOff.z * 3.0;
        float cs = cos(yaw), sn = sin(yaw);
        vec3 lp = position;
        vec2 xz = vec2(lp.x * cs - lp.z * sn, lp.x * sn + lp.z * cs) * (0.7 + 0.5 * aOff.w);
        float t = lp.y;
        float bend = sin(uTime * 1.9 + wxz.x * 0.8 + wxz.y * 0.55) * 0.55 + sin(uTime * 2.7 + wxz.y * 1.4) * 0.3
                   + 0.5 * sin(uTime * 0.6 + wxz.x * 0.11);
        xz += vec2(bend * 0.07, bend * 0.045) * t * t * (hh * 4.0);
        vec3 wp = vec3(wxz.x + xz.x, hgt(wxz) - 0.02 + t * hh, wxz.y + xz.y);
        // colour: ortho tint, graded greener; darker at the root, lighter at the tip
        vec3 o = pow(m.rgb, vec3(2.2));
        float lum = dot(o, vec3(0.2126, 0.7152, 0.0722));
        o = mix(vec3(lum), o, 1.1) * vec3(0.98, 1.16, 0.74) * 1.3;
        o = max(o, vec3(0.03, 0.06, 0.012));
        float ao = mix(0.62, 1.15, smoothstep(0.0, 0.9, t));
        float v = 0.8 + 0.4 * fract(aOff.z * 17.0);
        vCol = o * ao * v * 1.15;
        vT = t;
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vCol; varying float vT;
      #include <fog_pars_fragment>
      void main(){
        gl_FragColor = vec4(vCol, 1.0);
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
