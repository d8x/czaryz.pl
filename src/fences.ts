// Street-level survey fences (public/assets/fences.json): one InstancedMesh pair (posts + panels) per type and chunk.
// medium/high: a single chunk per type (frustum culling only). low: 100 m chunks hidden beyond ~120 m, Lambert materials, no shadows.
import * as THREE from 'three';
import type { FenceLine } from './assets';
import type { Quality } from './quality';

interface Height { at(x: number, z: number): number }

const SPACING = 2.5;
const FAR_LOW = 120;

// ------------------------------------------------------------------ procedural panel textures (white / grey on alpha; the instance colour tints them)
function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d')!];
}
function tex(c: HTMLCanvasElement, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** concrete openwork ("betonowe ażurowe"): slab with an arched top edge and an oval / diamond cut-out pattern. Aspect ~ 2.5 : 1.3 */
function concreteTexture(): THREE.CanvasTexture {
  const W = 512, H = 256, [c, x] = canvas(W, H);
  x.clearRect(0, 0, W, H);
  // slab with arched top (a shallow arc between two high corners is a convex bulge: the edge rises towards the middle by 12 %)
  x.fillStyle = '#f0f0ee';
  x.beginPath(); x.moveTo(0, H); x.lineTo(0, 0.2 * H); x.quadraticCurveTo(W / 2, -0.08 * H, W, 0.2 * H); x.lineTo(W, H); x.closePath(); x.fill();
  // frame stays solid, the field is cut: 2 rows of ovals + small diamonds between
  x.globalCompositeOperation = 'destination-out';
  const cols = 5, cw = (W - 40) / cols;
  for (let r = 0; r < 2; r++) {
    for (let k = 0; k < cols; k++) {
      const cx = 20 + cw * (k + 0.5), cy = H * (0.42 + r * 0.3);
      x.beginPath(); x.ellipse(cx, cy, cw * 0.3, H * 0.095, 0, 0, Math.PI * 2); x.fill();
    }
  }
  for (let k = 0; k <= cols; k++) {
    const cx = 20 + cw * k;
    for (const cy of [H * 0.57, H * 0.87]) { x.beginPath(); x.moveTo(cx, cy - 12); x.lineTo(cx + 9, cy); x.lineTo(cx, cy + 12); x.lineTo(cx - 9, cy); x.closePath(); x.fill(); }
  }
  x.globalCompositeOperation = 'source-over';
  // faint panel edge shading
  x.strokeStyle = 'rgba(0,0,0,0.25)'; x.lineWidth = 5; x.strokeRect(2, 2, W - 4, H - 4);
  return tex(c);
}

/** welded-rod panel: 1 horizontal rail top / bottom + vertical rods, diamond lattice lines (like the remiza fence) */
function rodTexture(): THREE.CanvasTexture {
  const W = 256, H = 128, [c, x] = canvas(W, H);
  x.clearRect(0, 0, W, H);
  x.strokeStyle = '#ffffff'; x.lineCap = 'butt';
  x.lineWidth = 10; x.beginPath(); x.moveTo(0, 6); x.lineTo(W, 6); x.moveTo(0, H - 6); x.lineTo(W, H - 6); x.stroke();
  x.lineWidth = 9; x.beginPath();
  for (let k = 0; k <= 8; k++) { x.moveTo(k * W / 8, 0); x.lineTo(k * W / 8, H); }
  x.stroke();
  x.lineWidth = 5; x.beginPath(); x.moveTo(0, H / 2); x.lineTo(W, H / 2); x.stroke();
  return tex(c);
}

/** metal pickets with pointed tops between two rails */
function picketTexture(): THREE.CanvasTexture {
  const W = 256, H = 128, [c, x] = canvas(W, H);
  x.clearRect(0, 0, W, H);
  x.fillStyle = '#ffffff';
  const n = 12;
  for (let k = 0; k < n; k++) {
    const cx = (k + 0.5) * W / n;
    x.beginPath(); x.moveTo(cx - 6, H); x.lineTo(cx - 6, 20); x.lineTo(cx, 0); x.lineTo(cx + 6, 20); x.lineTo(cx + 6, H); x.fill();
  }
  x.fillRect(0, 36, W, 9); x.fillRect(0, H - 30, W, 9);
  return tex(c);
}

/** wire mesh (siatka): diamond lines + a rail on top and a fine mesh; line width kept thick enough to survive alphaTest at distance */
function meshTexture(): THREE.CanvasTexture {
  const W = 256, H = 128, [c, x] = canvas(W, H);
  x.clearRect(0, 0, W, H);
  x.strokeStyle = '#ffffff'; x.lineWidth = 4;
  x.beginPath();
  const s = 20;
  for (let k = -H / s; k <= W / s + 1; k++) { x.moveTo(k * s, 0); x.lineTo(k * s + H, H); x.moveTo(k * s + H, 0); x.lineTo(k * s, H); }
  x.stroke();
  x.lineWidth = 9; x.beginPath(); x.moveTo(0, 4); x.lineTo(W, 4); x.moveTo(0, H - 4); x.lineTo(W, H - 4); x.stroke();
  const t = tex(c); t.generateMipmaps = true;
  return t;
}

/** vertical boards with dark gaps (opaque) */
function boardTexture(): THREE.CanvasTexture {
  const W = 256, H = 128, [c, x] = canvas(W, H);
  const n = 14;
  for (let k = 0; k < n; k++) {
    const v = 224 + ((k * 37) % 5) * 6;
    x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(k * W / n, 0, W / n - 1.5, H);
    x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillRect(k * W / n + W / n - 2, 0, 2, H);
  }
  x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(0, 22, W, 6); x.fillRect(0, H - 28, W, 6);
  return tex(c);
}

interface TypeSpec { map: () => THREE.Texture; alpha: boolean; post: [number, number]; postHex?: number; plinth?: number; postRaise: number; posts: 'metal' | 'concrete' | 'brick' }
const SPECS: Record<string, TypeSpec> = {
  concrete_openwork: { map: concreteTexture, alpha: true, post: [0.2, 0.2], postRaise: 0.08, posts: 'concrete' },
  metal_panel: { map: rodTexture, alpha: true, post: [0.08, 0.08], postRaise: 0.05, posts: 'metal' },
  metal_pickets: { map: picketTexture, alpha: true, post: [0.08, 0.08], postRaise: 0.1, posts: 'metal' },
  mesh: { map: meshTexture, alpha: true, post: [0.05, 0.05], postRaise: 0.05, posts: 'metal' },
  wood: { map: boardTexture, alpha: false, post: [0.1, 0.1], postRaise: 0.08, posts: 'concrete' },
  brick: { map: picketTexture, alpha: true, post: [0.38, 0.38], plinth: 0.35, postRaise: 0.15, posts: 'brick' },
};

interface Seg { x0: number; z0: number; x1: number; z1: number; h: number; rgb: [number, number, number]; type: string }

function resample(pts: [number, number][]): [number, number][] {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const n = Math.max(1, Math.round(L / SPACING)), step = L / n;
  const out: [number, number][] = [pts[0]];
  let want = step, acc = 0;
  for (let i = 1; i < pts.length && out.length <= n; i++) {
    const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (acc + l >= want - 1e-6 && out.length <= n) {
      const t = (want - acc) / (l || 1);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      want += step;
    }
    acc += l;
  }
  return out;
}

const _c = new THREE.Color();
const BRICK_POST = [0x9a4a38, 0xc5b08c, 0xb8aea0];

export function buildFences(lines: FenceLine[], hm: Height, q: Quality): THREE.Group | null {
  if (!lines.length) return null;
  const low = q.level === 'low';
  const group = new THREE.Group(); group.name = 'fences';
  // chunks: low = 100 m cells, else one chunk
  const chunks = new Map<string, Seg[]>();
  for (const f of lines) {
    if (!SPECS[f.type] || f.pts.length < 2) continue;
    const pts = resample(f.pts);
    for (let i = 1; i < pts.length; i++) {
      const s: Seg = { x0: pts[i - 1][0], z0: pts[i - 1][1], x1: pts[i][0], z1: pts[i][1], h: f.h, rgb: f.rgb, type: f.type };
      const key = low ? `${Math.floor((s.x0 + s.x1) / 200)}|${Math.floor((s.z0 + s.z1) / 200)}` : 'all';
      (chunks.get(key) ?? chunks.set(key, []).get(key)!).push(s);
    }
  }
  const unitQuad = new THREE.PlaneGeometry(1, 1); unitQuad.translate(0.5, 0.5, 0);      // x 0..1 along the run, y 0..1 up, faces +z
  const unitBox = new THREE.BoxGeometry(1, 1, 1); unitBox.translate(0, 0.5, 0);
  const textures = new Map<string, THREE.Texture>();
  const mats = new Map<string, THREE.Material>();
  const matFor = (type: string, kind: 'panel' | 'post'): THREE.Material => {
    const key = type + kind;
    let m = mats.get(key);
    if (m) return m;
    const sp = SPECS[type];
    if (kind === 'panel') {
      if (!textures.has(type)) textures.set(type, sp.map());
      const opt = { map: textures.get(type), side: THREE.DoubleSide, alphaTest: sp.alpha ? 0.45 : 0 };
      m = low ? new THREE.MeshLambertMaterial(opt) : new THREE.MeshStandardMaterial({ ...opt, roughness: type === 'concrete_openwork' || type === 'wood' ? 0.9 : 0.55, metalness: type === 'concrete_openwork' || type === 'wood' ? 0 : 0.35 });
    } else {
      m = low ? new THREE.MeshLambertMaterial({}) : new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: sp.posts === 'metal' ? 0.4 : 0 });
    }
    mats.set(key, m);
    return m;
  };
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  const meshes: { mesh: THREE.InstancedMesh; cx: number; cz: number; r: number }[] = [];
  for (const segs of chunks.values()) {
    const byType = new Map<string, Seg[]>();
    for (const s of segs) (byType.get(s.type) ?? byType.set(s.type, []).get(s.type)!).push(s);
    let sx = 0, sz = 0, n = 0, minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
    for (const s of segs) { sx += s.x0; sz += s.z0; n++; minx = Math.min(minx, s.x0); maxx = Math.max(maxx, s.x0); minz = Math.min(minz, s.z0); maxz = Math.max(maxz, s.z0); }
    const info = { cx: sx / n, cz: sz / n, r: Math.hypot(maxx - minx, maxz - minz) / 2 + 3 };
    for (const [type, list] of byType) {
      const sp = SPECS[type];
      const panels = new THREE.InstancedMesh(unitQuad, matFor(type, 'panel'), list.length);
      const posts = new THREE.InstancedMesh(unitBox, matFor(type, 'post'), list.length * 3 + 2);
      const PL = list.length * 2 + 1;   // plinth boxes live after the worst case of 2 posts per segment
      let pi = 0, pn = 0;
      const lastEnd = new Set<string>();
      list.forEach((s, k) => {
        const dx = s.x1 - s.x0, dz = s.z1 - s.z0, len = Math.hypot(dx, dz);
        if (!(len > 1e-3) || !Number.isFinite(len) || len > 30) { panels.setMatrixAt(k, ZERO); return; }   // guard: degenerate / absurd segment
        const g0 = hm.at(s.x0, s.z0), g1 = hm.at(s.x1, s.z1);
        const yaw = Math.atan2(-dz, dx);                     // local +x -> (dx, dz)
        const pitch = Math.atan2(g1 - g0, len);
        Q.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ')).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pitch));
        const plinth = sp.plinth ?? 0;
        const hPanel = s.h - plinth;
        P.set(s.x0, g0 + plinth - 0.02 + (sp.posts === 'metal' ? 0.05 : 0), s.z0);
        S.set(len, hPanel, 1);
        M.compose(P, Q, S);
        panels.setMatrixAt(k, M);
        _c.setRGB(s.rgb[0] / 255, s.rgb[1] / 255, s.rgb[2] / 255, THREE.SRGBColorSpace);
        panels.setColorAt(k, _c);
        // posts at both ends (shared posts are written once: the first segment writes its start, every segment its end)
        const putPost = (x: number, z: number, gy: number) => {
          const key = `${Math.round(x * 10)}|${Math.round(z * 10)}`;
          if (lastEnd.has(key)) return;
          lastEnd.add(key);
          Q.setFromAxisAngle(UP, yaw);
          P.set(x, gy - 0.15, z);
          S.set(sp.post[0], s.h + sp.postRaise + 0.15, sp.post[1]);
          M.compose(P, Q, S);
          posts.setMatrixAt(pn, M);
          if (sp.posts === 'brick') _c.setHex(BRICK_POST[(Math.abs(Math.round(s.x0 * 7 + s.z0 * 3)) >> 3) % 3] ?? 0xb8aea0);
          else if (sp.posts === 'concrete') _c.setRGB(s.rgb[0] / 255 * 0.92, s.rgb[1] / 255 * 0.92, s.rgb[2] / 255 * 0.92, THREE.SRGBColorSpace);
          else _c.setRGB(s.rgb[0] / 255 * 0.8, s.rgb[1] / 255 * 0.8, s.rgb[2] / 255 * 0.8, THREE.SRGBColorSpace);
          posts.setColorAt(pn, _c);
          pn++;
        };
        putPost(s.x0, s.z0, g0);
        putPost(s.x1, s.z1, g1);
        if (plinth > 0) {
          // low masonry plinth under the infill (brick fences)
          Q.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ')).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pitch));
          P.set(s.x0, Math.min(g0, g1) - 0.15, s.z0);
          S.set(len, plinth + 0.15 + Math.abs(g1 - g0) * 0.5, 0.25);
          // plinth is a box centred on the run: shift by half the run length along its axis
          const ax = dx / len, az = dz / len;
          P.x += ax * len / 2; P.z += az * len / 2;
          Q.setFromAxisAngle(UP, yaw);
          S.set(len, plinth + 0.15, 0.28);
          M.compose(P, Q, S);
          posts.setMatrixAt(PL + pi, M); _c.setHex(0xb8aea0); posts.setColorAt(PL + pi, _c); pi++;
        }
      });
      // posts[0..pn) then plinth boxes were written at offset PL + k: compact them
      if (pi > 0) {
        for (let k = 0; k < pi; k++) {
          posts.getMatrixAt(PL + k, M); posts.setMatrixAt(pn + k, M);
          posts.getColorAt(PL + k, _c); posts.setColorAt(pn + k, _c);
        }
      }
      posts.count = pn + pi;
      panels.instanceMatrix.needsUpdate = true; if (panels.instanceColor) panels.instanceColor.needsUpdate = true;
      posts.instanceMatrix.needsUpdate = true; if (posts.instanceColor) posts.instanceColor.needsUpdate = true;
      for (const m of [panels, posts]) {
        m.castShadow = !low; m.receiveShadow = !low; m.frustumCulled = false;
        m.userData.chunk = info;
        group.add(m); meshes.push({ mesh: m, ...info });
      }
    }
  }
  if (low) {
    group.userData.gfxUpdate = (cam: THREE.Vector3) => {
      for (const m of meshes) m.mesh.visible = Math.hypot(cam.x - m.cx, cam.z - m.cz) - m.r < FAR_LOW;
    };
  }
  return group;
}
