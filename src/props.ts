// Roadside props from public/assets/props.json: concrete LV poles (+ lamp arms), sagging wires, road signs, ground PV arrays,
// BDOT shrines and bus stops. low quality: no wires, simple materials.
import * as THREE from 'three';
import type { Props } from './assets';
import type { Quality } from './quality';
import { getMaterials } from './materials';
import { makeFoliageMaterial, makeFoliageDepthMaterial } from './foliage';
import { genHedgeKind } from './treegen';

interface Height { at(x: number, z: number): number }

const POLE_H = 9.0;
const ARM_Y = 8.55;               // conductor height above the pole base
const OFFS = [-0.72, -0.24, 0.24, 0.72];

function mat(q: Quality, opts: THREE.MeshStandardMaterialParameters): THREE.Material {
  return q.level === 'low' ? new THREE.MeshLambertMaterial(Object.fromEntries(Object.entries({ color: opts.color, emissive: opts.emissive, map: opts.map, vertexColors: opts.vertexColors, side: opts.side }).filter(([, v]) => v !== undefined))) : new THREE.MeshStandardMaterial(opts);
}

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const FONT = '"DejaVu Sans", "Liberation Sans", Arial, Helvetica, sans-serif';

function speedSign(text: string): THREE.Texture {
  return canvasTex(256, 256, (c) => {
    c.clearRect(0, 0, 256, 256);
    c.fillStyle = '#c4161c'; c.beginPath(); c.arc(128, 128, 126, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(128, 128, 92, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#111'; c.font = `bold 110px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, 128, 138);
  });
}
function boardSign(lines: string[], arrow: string | undefined, bg: string): THREE.Texture {
  return canvasTex(512, 160, (c) => {
    c.fillStyle = bg; c.fillRect(0, 0, 512, 160);
    c.strokeStyle = '#ffffff'; c.lineWidth = 6; c.strokeRect(6, 6, 500, 148);
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
    let size = 64;
    const room = arrow ? 400 : 470;
    for (const l of lines) { c.font = `bold ${size}px ${FONT}`; while (c.measureText(l).width > room && size > 20) { size -= 4; c.font = `bold ${size}px ${FONT}`; } }
    lines.forEach((l, i) => c.fillText(l, arrow ? 280 : 256, 80 + (i - (lines.length - 1) / 2) * size * 1.15));
    if (arrow) {   // white arrow pointing left
      c.beginPath(); c.moveTo(30, 80); c.lineTo(80, 40); c.lineTo(80, 64); c.lineTo(120, 64); c.lineTo(120, 96); c.lineTo(80, 96); c.lineTo(80, 120); c.closePath(); c.fill();
    }
  });
}

/** geometry merged from boxes with vertex colours (shrine, bus stop) */
class Soup {
  pos: number[] = []; col: number[] = []; idx: number[] = [];
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, hex: number) {
    const c = new THREE.Color(hex);
    const o = this.pos.length / 3;
    for (const [sx, sy, sz] of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) {
      this.pos.push(cx + sx * hx, cy + sy * hy, cz + sz * hz); this.col.push(c.r, c.g, c.b);
    }
    for (const f of [[0, 2, 1, 0, 3, 2], [4, 5, 6, 4, 6, 7], [0, 4, 7, 0, 7, 3], [1, 2, 6, 1, 6, 5], [3, 7, 6, 3, 6, 2], [0, 1, 5, 0, 5, 4]]) for (const k of f) this.idx.push(o + k);
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

export function buildProps(p: Props, hm: Height, q: Quality): THREE.Group {
  const group = new THREE.Group(); group.name = 'props';
  const low = q.level === 'low';
  const shadow = !low;

  // ---------------- poles: tapered concrete, 9 m; head = cross-arm + 4 insulators
  if (p.poles.length) {
    const pole = new THREE.CylinderGeometry(0.1, 0.17, POLE_H + 0.4, 8); pole.translate(0, (POLE_H + 0.4) / 2 - 0.4, 0);
    const poles = new THREE.InstancedMesh(pole, mat(q, { color: 0xc9c6bd, emissive: 0x24241f, roughness: 0.95 }), p.poles.length);
    const head = new THREE.BoxGeometry(1.9, 0.09, 0.09); head.translate(0, ARM_Y - 0.12, 0);       // cross-arm along local x
    const insG: THREE.BufferGeometry[] = [];
    for (const ox of OFFS) { const g = new THREE.CylinderGeometry(0.03, 0.045, 0.16, 6); g.translate(ox, ARM_Y - 0.02, 0); insG.push(g); }
    const heads = new THREE.InstancedMesh(head, mat(q, { color: 0x6d7074, emissive: 0x1a1b1c, roughness: 0.7 }), p.poles.length);
    const ins = insG.map((g) => new THREE.InstancedMesh(g, mat(q, { color: 0x5c3a24, roughness: 0.6 }), p.poles.length));
    const M = new THREE.Matrix4(), Qn = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1), UP = new THREE.Vector3(0, 1, 0);
    p.poles.forEach((o, i) => {
      Qn.setFromAxisAngle(UP, Math.atan2(-o.dz, o.dx));        // local +x (cross-arm) along the direction towards the road
      P.set(o.x, hm.at(o.x, o.z), o.z);
      M.compose(P, Qn, S);
      poles.setMatrixAt(i, M); heads.setMatrixAt(i, M); for (const m of ins) m.setMatrixAt(i, M);
    });
    for (const m of [poles, heads, ...ins]) { m.castShadow = shadow; m.frustumCulled = false; group.add(m); }
    // street lamps: arm (tilted 8 deg up) pointing at the road + luminaire head
    const lamps = p.poles.filter((o) => o.lamp);
    if (lamps.length) {
      const sg = new Soup();
      sg.box(0.8, ARM_Y + 0.2, 0, 0.8, 0.03, 0.03, 0x55585b);
      sg.box(1.55, ARM_Y + 0.12, 0, 0.3, 0.06, 0.13, 0x3d4043);
      sg.box(1.55, ARM_Y + 0.05, 0, 0.24, 0.015, 0.1, 0xe9e4c8);
      const lm = new THREE.InstancedMesh(sg.geometry(), mat(q, { vertexColors: true, roughness: 0.6 }), lamps.length);
      lamps.forEach((o, i) => {
        Qn.setFromAxisAngle(UP, Math.atan2(-o.dz, o.dx));
        P.set(o.x, hm.at(o.x, o.z), o.z);
        M.compose(P, Qn, S); lm.setMatrixAt(i, M);
      });
      lm.castShadow = shadow; lm.frustumCulled = false; group.add(lm);
    }
    // ---------------- wires: 4 catenary conductors per span (medium / high only)
    if (!low && p.wires.length) {
      const pts: number[] = [];
      const SEG = 12;
      for (const [a, b] of p.wires) {
        const A = p.poles[a], B = p.poles[b];
        if (!A || !B) continue;
        const ya = hm.at(A.x, A.z) + ARM_Y, yb = hm.at(B.x, B.z) + ARM_Y;
        const span = Math.hypot(B.x - A.x, B.z - A.z), sag = 0.0007 * span * span;
        const att = (o: typeof A, ox: number, y: number) => [o.x + o.dx * ox, y, o.z + o.dz * ox];
        OFFS.forEach((ox, k) => {
          const pa = att(A, ox, ya), pb = att(B, ox * (A.dx * B.dx + A.dz * B.dz >= 0 ? 1 : -1), yb);
          // slightly different sag per conductor so the four do not overlap perfectly
          const sg = sag * (0.92 + 0.05 * k);
          let prev: number[] | null = null;
          for (let s = 0; s <= SEG; s++) {
            const t = s / SEG;
            const cur = [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t - sg * 4 * t * (1 - t), pa[2] + (pb[2] - pa[2]) * t];
            if (prev) pts.push(prev[0], prev[1], prev[2], cur[0], cur[1], cur[2]);
            prev = cur;
          }
        });
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const wires = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x1d1f22 }));
      wires.frustumCulled = false; wires.name = 'wires';
      group.add(wires);
    }
  }

  // ---------------- signs
  const postMat = mat(q, { color: 0xb4b7ba, emissive: 0x202122, roughness: 0.6, metalness: 0.1 });
  const post = (x: number, z: number, h: number) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, h + 0.3, 6), postMat);
    m.position.set(x, hm.at(x, z) + (h - 0.3) / 2, z); m.castShadow = shadow; return m;
  };
  for (const s of p.signs) {
    const g = new THREE.Group();
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);                    // face normal
    const rx = fz, rz = -fx;                                              // across the board
    const gy = hm.at(s.x, s.z);
    if (s.kind === 'speed') {
      g.add(post(s.x, s.z, 2.3));
      const face = new THREE.Mesh(new THREE.CircleGeometry(0.34, 24), new THREE.MeshBasicMaterial({ map: speedSign(s.text), transparent: true, alphaTest: 0.5, side: THREE.FrontSide }));
      face.position.set(s.x + fx * 0.045, gy + 2.0, s.z + fz * 0.045); face.rotation.y = s.yaw;
      const back = new THREE.Mesh(new THREE.CircleGeometry(0.34, 24), new THREE.MeshBasicMaterial({ color: 0x9a9da0, side: THREE.BackSide }));
      back.position.set(s.x + fx * 0.04, gy + 2.0, s.z + fz * 0.04); back.rotation.y = s.yaw;
      g.add(face, back);
    } else {
      const wide = s.kind === 'village' ? 1.0 : 1.5, tall = s.kind === 'village' ? 0.33 : 0.46;
      const lines = s.kind === 'village' ? [s.text] : s.text.split(' / ');
      const bg = '#1c6b3a';
      const half = wide / 2 - 0.12;
      g.add(post(s.x + rx * half, s.z + rz * half, 2.6), post(s.x - rx * half, s.z - rz * half, 2.6));
      const tx = boardSign(lines, s.arrow, bg);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(wide, tall), new THREE.MeshBasicMaterial({ map: tx, side: THREE.FrontSide }));
      face.position.set(s.x + fx * 0.05, gy + 2.25, s.z + fz * 0.05); face.rotation.y = s.yaw;
      const back = new THREE.Mesh(new THREE.PlaneGeometry(wide, tall), new THREE.MeshBasicMaterial({ color: 0x8a8d90, side: THREE.BackSide }));
      back.position.set(s.x + fx * 0.045, gy + 2.25, s.z + fz * 0.045); back.rotation.y = s.yaw;
      g.add(face, back);
    }
    group.add(g);
  }

  // ---------------- ground PV arrays: tilted dark-blue modules on a steel frame, facing south (+z)
  if (p.pv.length) {
    const total = p.pv.reduce((n, a) => n + a.cols * a.rows, 0);
    const panel = new THREE.BoxGeometry(1.0, 0.04, 1.65);
    const modTex = canvasTex(64, 128, (c) => {
      c.fillStyle = '#1a2a4d'; c.fillRect(0, 0, 64, 128); c.strokeStyle = '#8fa0c0'; c.lineWidth = 1.2;
      for (let i = 1; i < 6; i++) { c.beginPath(); c.moveTo(i * 64 / 6, 0); c.lineTo(i * 64 / 6, 128); c.stroke(); }
      for (let i = 1; i < 10; i++) { c.beginPath(); c.moveTo(0, i * 12.8); c.lineTo(64, i * 12.8); c.stroke(); }
    });
    const pm = new THREE.InstancedMesh(panel, mat(q, { map: modTex, roughness: 0.35, metalness: 0.3 }), total);
    const legs = new Soup();
    const M = new THREE.Matrix4(), Qn = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1), E = new THREE.Euler();
    let n = 0;
    const tilt = THREE.MathUtils.degToRad(30);
    for (const a of p.pv) {
      const rowD = 2.6;
      for (let r = 0; r < a.rows; r++) {
        for (let c = 0; c < a.cols; c++) {
          const lx = (c - (a.cols - 1) / 2) * 1.04, lz = (r - (a.rows - 1) / 2) * rowD;
          const cs = Math.cos(a.yaw), sn = Math.sin(a.yaw);
          const wx = a.x + lx * cs + lz * sn, wz = a.z - lx * sn + lz * cs;
          // module low edge to the south (+z): rotate about x so the +y normal tips towards +z
          E.set(tilt, a.yaw, 0, 'YXZ'); Qn.setFromEuler(E);
          P.set(wx, hm.at(wx, wz) + 0.45 + Math.sin(tilt) * 0.82, wz);
          M.compose(P, Qn, S); pm.setMatrixAt(n++, M);
        }
      }
    }
    pm.castShadow = shadow; pm.frustumCulled = false; group.add(pm);
    for (const a of p.pv) {
      const cs = Math.cos(a.yaw), sn = Math.sin(a.yaw);
      for (let r = 0; r < a.rows; r++) {
        const lz = (r - (a.rows - 1) / 2) * 2.6;
        for (let c = 0; c <= a.cols; c += Math.max(1, Math.floor(a.cols / 2))) {
          const lx = (c - a.cols / 2) * 1.04;
          const wx = a.x + lx * cs + lz * sn, wz = a.z - lx * sn + lz * cs;
          const gy = hm.at(wx, wz);
          legs.box(wx, gy + 0.35, wz, 0.03, 0.4, 0.03, 0x9aa0a4);
        }
      }
    }
    if (legs.idx.length) { const lm = new THREE.Mesh(legs.geometry(), mat(q, { vertexColors: true, roughness: 0.5, metalness: 0.4 })); lm.frustumCulled = false; group.add(lm); }
  }

  // ---------------- BDOT shrines (roadside cross / figure on a plinth) and bus stops (shelter)
  const place = (g: THREE.Object3D, o: { x: number; z: number; yaw: number }) => { g.position.set(o.x, hm.at(o.x, o.z), o.z); g.rotation.y = o.yaw; g.traverse((m) => { m.castShadow = shadow; }); group.add(g); };
  if (p.shrines.length) {
    const sg = new Soup();
    sg.box(0, 0.45, 0, 0.5, 0.45, 0.5, 0xb4aea4);            // plinth
    sg.box(0, 1.35, 0, 0.4, 0.45, 0.4, 0xd8d3c8);            // body
    sg.box(0, 1.85, 0.0, 0.3, 0.05, 0.3, 0x6b4a3a);          // small roof
    sg.box(0, 2.0, 0.0, 0.18, 0.1, 0.18, 0x6b4a3a);
    sg.box(0, 2.45, 0, 0.04, 0.35, 0.04, 0x2e2a26);          // cross
    sg.box(0, 2.6, 0, 0.17, 0.04, 0.04, 0x2e2a26);
    const geo = sg.geometry();
    const m = mat(q, { vertexColors: true, roughness: 0.9 });
    for (const s of p.shrines) place(new THREE.Mesh(geo, m), s);
  }
  if (p.busStops.length) {
    const sg = new Soup();
    for (const x of [-1.5, 1.5]) for (const z of [-0.6, 0.6]) sg.box(x, 1.2, z, 0.04, 1.2, 0.04, 0x3d4a58);
    sg.box(0, 2.45, 0, 1.7, 0.05, 0.8, 0x2f3b47);            // roof
    sg.box(0, 1.3, -0.6, 1.45, 1.0, 0.02, 0x9fb5c4);          // back panel (glazing)
    sg.box(0, 0.5, -0.4, 1.2, 0.04, 0.2, 0x7a5a3a);          // bench
    sg.box(0, 0.25, -0.4, 1.1, 0.25, 0.03, 0x3d4a58);
    sg.box(2.0, 1.6, 0.9, 0.02, 0.35, 0.02, 0x3d4a58);       // sign post + plate
    sg.box(2.0, 2.2, 0.9, 0.3, 0.3, 0.015, 0xf2c200);
    const geo = sg.geometry();
    const m = mat(q, { vertexColors: true, roughness: 0.7, metalness: 0.2 });
    for (const s of p.busStops) place(new THREE.Mesh(geo, m), s);
  }
  // ---------------- notice board (wooden, small roof), stork nest on a pole
  if (p.boards?.length) {
    const sg = new Soup();
    for (const x of [-0.7, 0.7]) sg.box(x, 1.0, 0, 0.05, 1.0, 0.05, 0x5a3f2a);
    sg.box(0, 1.45, 0.02, 0.8, 0.45, 0.02, 0xc9b48a);        // board
    sg.box(0, 1.45, 0.045, 0.7, 0.35, 0.005, 0xe9e2cf);      // paper
    sg.box(0, 2.05, 0.1, 0.9, 0.04, 0.22, 0x4a3a30);         // roof
    const geo = sg.geometry();
    const m = mat(q, { vertexColors: true, roughness: 0.9 });
    for (const s of p.boards) place(new THREE.Mesh(geo, m), s);
  }
  const storks = p.poles.filter((o) => o.stork);
  if (storks.length) {
    const sg = new Soup();
    sg.box(0, 0.12, 0, 0.7, 0.12, 0.7, 0x6a5236); sg.box(0, 0.3, 0, 0.55, 0.06, 0.55, 0x7d6444);
    sg.box(0, 0.5, 0, 0.12, 0.2, 0.08, 0xf2f0ea);          // bird: body
    sg.box(0.1, 0.8, 0, 0.04, 0.12, 0.04, 0xf2f0ea); sg.box(0.18, 0.88, 0, 0.1, 0.02, 0.02, 0xd9472f);
    const geo = sg.geometry();
    const m = mat(q, { vertexColors: true, roughness: 0.95 });
    for (const o of storks) { const n = new THREE.Mesh(geo, m); n.position.set(o.x, hm.at(o.x, o.z) + POLE_H, o.z); n.castShadow = shadow; group.add(n); }
  }

  // ---------------- surveyed roadside greenery: thuja rows, clipped hedges, shrub rows (instanced blobs along polylines)
  if (p.veg?.length) {
    const spec = { thuja: { step: 0.8, w: 0.55, col: [0.07, 0.2, 0.07] }, hedge: { step: 0.7, w: 0.6, col: [0.1, 0.24, 0.08] }, shrub: { step: 1.5, w: 0.9, col: [0.16, 0.28, 0.09] } } as const;
    const items: { x: number; z: number; sx: number; sy: number; kind: keyof typeof spec; k: number }[] = [];
    let k = 0;
    for (const v of p.veg) {
      const sp = spec[v.kind];
      for (let i = 1; i < v.pts.length; i++) {
        const [x0, z0] = v.pts[i - 1], [x1, z1] = v.pts[i]; const len = Math.hypot(x1 - x0, z1 - z0); const n = Math.max(1, Math.round(len / sp.step));
        for (let j = 0; j <= n; j++) {
          const t = j / n; if (!Number.isFinite(t)) continue;
          items.push({ x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t, sx: sp.w * (v.kind === 'shrub' ? v.h * 0.35 : 1), sy: v.h, kind: v.kind, k: k++ });
        }
      }
    }
    // shared foliage look: vertex-noise colour (dark core low, lighter bumpy tips) x per-instance colour
    const hash3 = (x: number, y: number, z: number) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
    const finish = (g: THREE.BufferGeometry, noiseAmp: number) => {
      g = g.index ? g.toNonIndexed() : g; g.deleteAttribute('uv');
      const pa = g.getAttribute('position'); const col = new Float32Array(pa.count * 3);
      for (let i = 0; i < pa.count; i++) {
        const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
        const n = hash3(Math.round(x * 6), Math.round(y * 6), Math.round(z * 6));
        const l = (0.55 + 0.6 * Math.min(1, Math.max(0, y))) * (0.85 + noiseAmp * n);
        col[i * 3] = l * (1 + 0.15 * n); col[i * 3 + 1] = l; col[i * 3 + 2] = l * 0.9;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
    };
    const bump = (g: THREE.BufferGeometry, amp: number, f: number) => { // displace along direction from the axis, hashed per rounded position so seams stay closed
      const pa = g.getAttribute('position');
      for (let i = 0; i < pa.count; i++) {
        const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i); const r = 1 + amp * (hash3(Math.round(x * f), Math.round(y * f), Math.round(z * f)) - 0.5);
        pa.setXYZ(i, x * r, y + amp * 0.3 * (hash3(Math.round(z * f), Math.round(x * f), Math.round(y * f)) - 0.5), z * r);
      }
      return g;
    };
    // thuja: slim irregular cone (8 sides, 4 rings, ~56 tris); hedge: bumpy boxy volume; shrub: lumpy blob
    const cone = new THREE.CylinderGeometry(0.06, 1, 1, 8, 4, true); cone.translate(0, 0.5, 0);
    { const pa = cone.getAttribute('position'); for (let i = 0; i < pa.count; i++) { const y = pa.getY(i); const k = 1 - 0.4 * Math.pow(y, 1.6); pa.setXYZ(i, pa.getX(i) * k * (0.85 + 0.3 * hash3(Math.round(y * 4), Math.round(pa.getX(i) * 5), Math.round(pa.getZ(i) * 5))), y, pa.getZ(i) * k); } }
    const box = new THREE.BoxGeometry(2, 1, 2, 3, 3, 3); box.translate(0, 0.5, 0);
    { const pa = box.getAttribute('position'); for (let i = 0; i < pa.count; i++) { const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i); // round the top edge a little
        pa.setXYZ(i, x * (1 - 0.18 * y * y), y, z * (1 - 0.18 * y * y)); } }
    const fol = q.treeDetail === 'high' ? getMaterials()?.foliage ?? null : null;
    const geos: Record<string, THREE.BufferGeometry> = fol ? { thuja: genHedgeKind('thuja'), hedge: genHedgeKind('hedge'), shrub: genHedgeKind('shrub') } : {
      thuja: finish(bump(cone, 0.22, 5), 0.5), hedge: finish(bump(box, 0.2, 3), 0.55),
      shrub: finish(bump(new THREE.IcosahedronGeometry(1, 1).translate(0, 0.5, 0), 0.35, 3), 0.6),
    };
    const folOpts = fol ? { tex: fol, cardFix: 1, translucency: 0.8 } : null;
    const folMat = folOpts ? makeFoliageMaterial(folOpts) : null, folDepth = folOpts ? makeFoliageDepthMaterial(folOpts) : null;
    const kinds = ['thuja', 'hedge', 'shrub'] as const;
    const M = new THREE.Matrix4(), Qn = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color(), UP = new THREE.Vector3(0, 1, 0);
    for (const kind of kinds) {
      const list = items.filter((it) => it.kind === kind); if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(geos[kind], folMat ?? mat(q, { color: 0xffffff, roughness: 1, vertexColors: true }), list.length);
      if (folDepth) mesh.customDepthMaterial = folDepth;
      list.forEach((it, n) => {
        const r = ((Math.imul(it.k, 2654435761) >>> 0) % 1000) / 1000, r2 = ((Math.imul(it.k + 7, 2246822519) >>> 0) % 1000) / 1000;
        const h = Number.isFinite(it.sy) ? Math.min(it.sy * (kind === 'hedge' ? 0.94 + 0.12 * r : 0.8 + 0.4 * r), 8) : 1;
        Qn.setFromAxisAngle(UP, kind === 'hedge' ? (r < 0.5 ? 0 : Math.PI) : r * 6.28); // hedges stay axis-aligned along the run
        P.set(it.x, hm.at(it.x, it.z) - 0.05, it.z);
        const w = kind === 'thuja' ? it.sx * (0.8 + 0.4 * r2) : it.sx * (0.92 + 0.16 * r2);
        S.set(w, h, w * (kind === 'hedge' ? 0.9 : 1));
        M.compose(P, Qn, S); mesh.setMatrixAt(n, M);
        const c = spec[kind].col; const v = 0.75 + 0.6 * r2; if (fol) { const k2 = 0.85 + 0.3 * r2; C.setRGB(k2 * (0.92 + 0.16 * r), k2, k2 * (0.9 + 0.2 * r)); } else C.setRGB(c[0] * v * (1.15 - 0.3 * r), c[1] * v * (0.9 + 0.2 * r), c[2] * v);
        mesh.setColorAt(n, C);
      });
      mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = shadow; mesh.frustumCulled = false; group.add(mesh);
    }
  }
  return group;
}
