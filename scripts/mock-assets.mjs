// Dev-only: generates a mock asset set per docs/ASSETS.md into public/assets-mock/.
// Usage: node scripts/mock-assets.mjs [--trees=6000]
import { Document, NodeIO } from '@gltf-transform/core';
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/assets-mock');
mkdirSync(out, { recursive: true });
const nTrees = Number((process.argv.find((a) => a.startsWith('--trees=')) || '--trees=6000').split('=')[1]);

let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

// ---- terrain
const cell = 2, cols = 201, rows = 201, x0 = -200, z0 = -200;
const H = (x, z) => 4 + 3 * Math.sin(x / 55) * Math.cos(z / 70) + 0.012 * x + 1.5 * Math.sin(z / 23 + x / 41);
const hm = new Float32Array(cols * rows);
for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) hm[r * cols + c] = H(x0 + c * cell, z0 + r * cell);
writeFileSync(path.join(out, 'terrain_h.f32'), Buffer.from(hm.buffer));

// ---- ortho (PNG data under the contract name .jpg; browsers sniff content)
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; rgb(y, w).copy(raw, y * (w * 3 + 1) + 1); }
  const chunk = (t, d) => {
    const b = Buffer.alloc(12 + d.length);
    b.writeUInt32BE(d.length, 0); b.write(t, 4, 'ascii'); d.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)) >>> 0, 8 + d.length); return b;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const TS = 1024, WW = (cols - 1) * cell;
const roadZ = (x) => 6 * Math.sin(x / 60);
writeFileSync(path.join(out, 'terrain_ortho.jpg'), png(TS, TS, (py, w) => {
  const row = Buffer.alloc(w * 3);
  const z = z0 + (py / (TS - 1)) * WW;
  for (let px = 0; px < w; px++) {
    const x = x0 + (px / (TS - 1)) * WW;
    const n = (Math.sin(px * 0.31 + py * 0.17) + Math.sin(px * 0.07 - py * 0.11) + Math.sin(px * 0.9) * Math.sin(py * 0.8)) * 6;
    let c = [88 + n, 120 + n * 1.5, 62 + n];
    if (((Math.floor(x / 30) + Math.floor(z / 30)) & 1) === 0) c = [c[0] + 12, c[1] + 10, c[2] + 6];
    if (Math.abs(z - roadZ(x)) < 3) c = [110, 108, 104];
    row[px * 3] = Math.max(0, Math.min(255, c[0])); row[px * 3 + 1] = Math.max(0, Math.min(255, c[1])); row[px * 3 + 2] = Math.max(0, Math.min(255, c[2]));
  }
  return row;
}));

// ---- buildings
const infos = [];
const walls = { pos: [], nor: [], uv: [], bid: [], fac: [] };
const roofs = { pos: [], nor: [], uv: [], bid: [], col: [] };
function tri(g, p0, p1, p2, n, uvs, id, extra) {
  const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
  const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  let order = [0, 1, 2];
  if (cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0) order = [0, 2, 1];
  const P = [p0, p1, p2];
  for (const k of order) { g.pos.push(...P[k]); g.nor.push(...n); g.uv.push(...uvs[k]); g.bid.push(id); extra(); }
}
function addHouse(cx, cz, len, wid, ang, construction, roadSide) {
  const id = infos.length;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const loc = [[-len / 2, -wid / 2], [len / 2, -wid / 2], [len / 2, wid / 2], [-len / 2, wid / 2]];
  const fp = loc.map(([a, b]) => [cx + a * ca - b * sa, cz + a * sa + b * ca]);
  const g = H(cx, cz), eave = construction ? 2.6 : 3.1, ridge = construction ? 2.6 : 3.1 + wid * 0.32;
  const rgb = [[0.45, 0.12, 0.08], [0.3, 0.3, 0.32], [0.38, 0.17, 0.1], [0.12, 0.2, 0.3]][Math.floor(rnd() * 4)];
  infos.push({ i: id, id: 'MOCK.' + id, source: construction ? 'construction' : 'lod2', footprint: fp, ground: g, eave: eave - g, ridge: ridge - g, area: len * wid, roofRGB: rgb.map((v) => Math.round(v * 255)), label: 'Czaryż ' + (id + 1) });
  const bot = g - 0.8;
  for (let e = 0; e < 4; e++) {
    const a = fp[e], b = fp[(e + 1) % 4];
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
    const n = [dz / L, 0, -dx / L]; // outward for this winding (verified below by facade test only)
    // make sure normal points away from centre
    const mx = (a[0] + b[0]) / 2 - cx, mz = (a[1] + b[1]) / 2 - cz;
    if (n[0] * mx + n[2] * mz < 0) { n[0] = -n[0]; n[2] = -n[2]; }
    const facade = (n[2] * roadSide > 0.7) ? 1 : 0;
    const fx = () => walls.fac.push(facade);
    const A0 = [a[0], bot, a[1]], B0 = [b[0], bot, b[1]], A1 = [a[0], eave, a[1]], B1 = [b[0], eave, b[1]];
    const v0 = bot - g, v1 = eave - g;
    tri(walls, A0, B0, B1, n, [[0, v0], [L, v0], [L, v1]], id, fx);
    tri(walls, A0, B1, A1, n, [[0, v0], [L, v1], [0, v1]], id, fx);
    if (!construction && (e === 1 || e === 3)) { // gable ends (short sides)
      const M = [(a[0] + b[0]) / 2, ridge, (a[1] + b[1]) / 2];
      tri(walls, A1, B1, M, n, [[0, v1], [L, v1], [L / 2, ridge - g]], id, fx);
    }
  }
  if (!construction) {
    const ov = 0.4, hw = wid / 2 + ov, hl = len / 2 + ov;
    const w2 = (a, b, y) => [cx + a * ca - b * sa, y, cz + a * sa + b * ca];
    for (const s of [-1, 1]) {
      const E0 = w2(-hl, s * hw, eave - 0.25), E1 = w2(hl, s * hw, eave - 0.25), R0 = w2(-hl, 0, ridge), R1 = w2(hl, 0, ridge);
      const sl = Math.hypot(hw, ridge - eave + 0.25);
      const nl = [-sa * s * (ridge - eave + 0.25) / sl * 0 + 0, 0, 0];
      // slope normal in local frame: (0, hw, -s*(rise)) normalised -> rotate
      const rise = ridge - eave + 0.25, nn = Math.hypot(hw, rise);
      const lb = s * rise / nn, ly = hw / nn;
      const n = [-lb * sa, ly, lb * ca];
      const k = () => { const c = rgb; roofs.col.push(c[0], c[1], c[2]); };
      const uvs = [[0, 0], [0, len + 2 * ov], [sl, len + 2 * ov], [sl, 0]]; // u along slope, v along ridge
      tri(roofs, E0, E1, R1, n, [uvs[0], uvs[1], uvs[2]], id, k);
      tri(roofs, E0, R1, R0, n, [uvs[0], uvs[2], uvs[3]], id, k);
    }
  }
}
// houses along a road, both sides
let hx = -170;
const places = { addresses: [], places: [{ name: 'Pod Lasem', x: -120, z: 150 }, { name: 'Górka', x: 140, z: -140 }] };
while (hx < 150) {
  const len = 9 + rnd() * 5, wid = 6 + rnd() * 3;
  const side = rnd() < 0.5 ? -1 : 1;
  const rz = roadZ(hx);
  addHouse(hx, rz + side * (16 + rnd() * 8), len, wid, (rnd() - 0.5) * 0.25, false, -side);
  if (rnd() < 0.6) addHouse(hx + 6, rz - side * (18 + rnd() * 6), 8 + rnd() * 4, 6 + rnd() * 2, (rnd() - 0.5) * 0.4, rnd() < 0.15, side);
  hx += 22 + rnd() * 14;
}
addHouse(60, 90, 10, 7, 0.6, true, -1); // construction site
for (const b of infos) { const [x, z] = b.footprint[0]; places.addresses.push({ label: b.label, x: x, z: z }); }

const doc = new Document();
const buf = doc.createBuffer();
const mk = (name, g, extra) => {
  const prim = doc.createPrimitive();
  const acc = (type, arr, n) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  prim.setAttribute('POSITION', acc('VEC3', new Float32Array(g.pos)));
  prim.setAttribute('NORMAL', acc('VEC3', new Float32Array(g.nor)));
  prim.setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(g.uv)));
  prim.setAttribute('_BUILDING', acc('SCALAR', new Float32Array(g.bid)));
  extra(prim, acc);
  prim.setMaterial(doc.createMaterial(name));
  return doc.createMesh(name).addPrimitive(prim);
};
const mw = mk('walls', walls, (p, acc) => p.setAttribute('_FACADE', acc('SCALAR', new Float32Array(walls.fac))));
const mr = mk('roofs', roofs, (p, acc) => p.setAttribute('COLOR_0', acc('VEC3', new Float32Array(roofs.col))));
const scene = doc.createScene('s');
scene.addChild(doc.createNode('walls').setMesh(mw)).addChild(doc.createNode('roofs').setMesh(mr));
await new NodeIO().write(path.join(out, 'buildings.glb'), doc);
writeFileSync(path.join(out, 'buildings.json'), JSON.stringify(infos));

// ---- roads
const dens = (f, a, b, step = 4) => { const p = []; for (let t = a; t <= b; t += step) { const [x, z] = f(t); p.push([x, H(x, z) , z]); } return p; };
const roads = [
  { type: 'tertiary', width: 5.5, name: null, pts: dens((t) => [t, roadZ(t)], -196, 196) },
  { type: 'residential', width: 4, name: null, pts: dens((t) => [20 + t * 0.1, t], -196, 196) },
  { type: 'track', width: 3, name: null, pts: dens((t) => [-196 + t, 120 + 30 * Math.sin(t / 40)], 0, 392) },
];
writeFileSync(path.join(out, 'roads.json'), JSON.stringify(roads));

// ---- trees
const near = (x, z) => {
  if (Math.abs(z - roadZ(x)) < 5) return true;
  if (Math.abs(x - (20 + z * 0.1)) < 4) return true;
  return infos.some((b) => Math.hypot(b.footprint[0][0] - x, b.footprint[0][1] - z) < 14);
};
const tr = [];
while (tr.length < nTrees * 5) {
  const x = x0 + 4 + rnd() * (WW - 8), z = z0 + 4 + rnd() * (WW - 8);
  if (near(x, z)) continue;
  tr.push(x, H(x, z), z, 5 + rnd() * 14, 1.5 + rnd() * 3);
}
writeFileSync(path.join(out, 'trees.bin'), Buffer.from(new Float32Array(tr).buffer));
writeFileSync(path.join(out, 'places.json'), JSON.stringify(places));

writeFileSync(path.join(out, 'meta.json'), JSON.stringify({
  origin: { E0: 562839, N0: 317541, H0: 0, crs: 'EPSG:2180' },
  bounds: { minX: x0, maxX: x0 + WW, minZ: z0, maxZ: z0 + WW },
  terrain: { heights: 'terrain_h.f32', cols, rows, cell, x0, z0, texture: 'terrain_ortho.jpg' },
  spawn: { x: 0, z: roadZ(0) + 0, yaw: 0 },
  files: { buildings: 'buildings.glb', buildingsInfo: 'buildings.json', roads: 'roads.json', trees: 'trees.bin', places: 'places.json' },
  attribution: 'Dane: GUGiK (geoportal.gov.pl), © OpenStreetMap contributors',
  generated: new Date().toISOString(),
}, null, 1));
console.log('mock assets written to', out, '- houses:', infos.length, 'trees:', nTrees);
