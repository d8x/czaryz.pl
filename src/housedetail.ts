// Close-up house detail (medium/high): real recessed windows and doors (the wall shader discards the opening, this adds the reveal,
// frame, glass, sill and casing behind it), roof edge overhang, fascia, gutters and downpipes. Everything is merged into two meshes.
// The window layout below is a port of the wall fragment shader in buildings.ts (WALL_FRAG): keep the two in sync.
import * as THREE from 'three';
import type { BuildingInfo } from './assets';

const CELL = 3.5, WIN_HW = 0.67, WIN_H = 1.44, DOOR_H = 2.22, MIN_CELL = 1.45;
const DOOR_MODE: Record<string, number> = { left: 1, center: 2, right: 3, side: 4, none: 5 };

/** integer hash shared with the wall shader (hwin): decides whether a window cell is present. */
export function hwin(a: number, b: number, c: number, d: number): number {
  let x = (Math.imul(a, 747796405) + Math.imul(b, 0xac564b05 | 0) + Math.imul(c, 277803737) + Math.imul(d, 0xc2b2ae3d | 0)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; x = Math.imul(x, 0x85ebca77 | 0) >>> 0; x = (x ^ (x >>> 13)) >>> 0; x = Math.imul(x, 0xc2b2ae3d | 0) >>> 0; x = (x ^ (x >>> 16)) >>> 0;
  return (x >>> 8) / 16777216;
}

const hexOf = (c?: number[], d = 0x888888) => (c ? (c[0] << 16) | (c[1] << 8) | c[2] : d);
const shade = (hex: number, k: number) => {
  const r = Math.min(255, Math.round(((hex >> 16) & 255) * k)), g = Math.min(255, Math.round(((hex >> 8) & 255) * k)), b = Math.min(255, Math.round((hex & 255) * k));
  return (r << 16) | (g << 8) | b;
};
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return h >>> 0;
}

class Mesher {
  pos: number[] = []; nor: number[] = []; col: number[] = []; idx: number[] = [];
  private c = new THREE.Color();
  /** quad a,b,c,d; wound so that its normal agrees with the desired normal n */
  quad(a: number[], b: number[], c: number[], d: number[], n: number[], hex: number) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    const flip = gx * n[0] + gy * n[1] + gz * n[2] < 0;
    const o = this.pos.length / 3;
    this.c.setHex(hex, THREE.SRGBColorSpace);
    for (const p of [a, b, c, d]) { this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); this.col.push(this.c.r, this.c.g, this.c.b); }
    if (flip) this.idx.push(o, o + 2, o + 1, o, o + 3, o + 2); else this.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  mesh(mat: THREE.Material, name: string, shadow: boolean): THREE.Mesh | null {
    if (!this.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = shadow; m.receiveShadow = true; m.frustumCulled = false; m.name = name;
    return m;
  }
}

/** local frame on a wall: x along the wall, y up, z out of it */
class Fr {
  constructor(public ox: number, public oz: number, public dx: number, public dz: number, public nx: number, public nz: number, public y: number) {}
  p(x: number, y: number, z: number): number[] { return [this.ox + this.dx * x + this.nx * z, this.y + y, this.oz + this.dz * x + this.nz * z]; }
  get n(): number[] { return [this.nx, 0, this.nz]; }
  get d(): number[] { return [this.dx, 0, this.dz]; }
}
const NEG = (v: number[]) => [-v[0], -v[1], -v[2]];

function box(M: Mesher, f: Fr, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: number, hexTop = hex) {
  M.quad(f.p(x0, y0, z1), f.p(x1, y0, z1), f.p(x1, y1, z1), f.p(x0, y1, z1), f.n, hex);            // front
  M.quad(f.p(x1, y0, z0), f.p(x1, y0, z1), f.p(x1, y1, z1), f.p(x1, y1, z0), f.d, hex);            // +x
  M.quad(f.p(x0, y0, z0), f.p(x0, y0, z1), f.p(x0, y1, z1), f.p(x0, y1, z0), NEG(f.d), hex);        // -x
  M.quad(f.p(x0, y1, z0), f.p(x1, y1, z0), f.p(x1, y1, z1), f.p(x0, y1, z1), [0, 1, 0], hexTop);   // top
  M.quad(f.p(x0, y0, z0), f.p(x1, y0, z0), f.p(x1, y0, z1), f.p(x0, y0, z1), [0, -1, 0], hex);     // bottom
}

function inPoly(fp: [number, number][], x: number, z: number): boolean {
  let ins = false;
  for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) {
    const a = fp[i], b = fp[j];
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) ins = !ins;
  }
  return ins;
}

interface WallGroup {
  bi: number; lo: number; wl: number; top: number; fac: boolean;
  ox: number; oz: number; dx: number; dz: number; nx: number; nz: number; yOff: number;
  iv: number[][]; // merged covered [u0, u1] intervals
}

/** wall planes (same grouping as computeWallLengths): origin at u = lo, direction of growing u, outward normal, covered u intervals */
function wallGroups(g: THREE.BufferGeometry, infos: BuildingInfo[]): WallGroup[] {
  const pos = g.getAttribute('position'), uv = g.getAttribute('uv'), bA = g.getAttribute('aBuilding'), fA = g.getAttribute('aFacade');
  const idx = g.index, triCount = (idx ? idx.count : pos.count) / 3;
  const vi = (t: number, k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  const groups = new Map<string, { bi: number; lo: number; hi: number; top: number; fac: number; n: number; vlo: number; vhi: number; tris: number[][] }>();
  for (let t = 0; t < triCount; t++) {
    const a = vi(t, 0), b = vi(t, 1), c = vi(t, 2);
    const ux = pos.getX(b) - pos.getX(a), uz = pos.getZ(b) - pos.getZ(a), vx = pos.getX(c) - pos.getX(a), vz = pos.getZ(c) - pos.getZ(a);
    const uy = pos.getY(b) - pos.getY(a), vy = pos.getY(c) - pos.getY(a);
    let nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, nz);
    if (nl < 1e-9) continue;
    nx /= nl; nz /= nl;
    if (nx < -1e-4 || (Math.abs(nx) <= 1e-4 && nz < 0)) { nx = -nx; nz = -nz; }
    const off = nx * pos.getX(a) + nz * pos.getZ(a);
    const bi = Math.round(bA.getX(a));
    const key = `${bi}|${Math.round(Math.atan2(nz, nx) * 50)}|${Math.round(off * 10)}`;
    let gr = groups.get(key);
    if (!gr) groups.set(key, (gr = { bi, lo: Infinity, hi: -Infinity, top: -Infinity, fac: fA ? fA.getX(a) : 0, n: 0, vlo: -1, vhi: -1, tris: [] }));
    let tl = Infinity, th = -Infinity;
    for (const v of [a, b, c]) {
      const u = uv.getX(v);
      if (u < gr.lo) { gr.lo = u; gr.vlo = v; }
      if (u > gr.hi) { gr.hi = u; gr.vhi = v; }
      tl = Math.min(tl, u); th = Math.max(th, u);
      gr.top = Math.max(gr.top, uv.getY(v));
    }
    gr.tris.push([tl, th]);
  }
  const out: WallGroup[] = [];
  for (const gr of groups.values()) {
    const wl = gr.hi - gr.lo;
    if (wl < 2.5 || gr.vlo < 0 || gr.vhi < 0) continue;
    const b = infos[gr.bi];
    if (!b) continue;
    const x0 = pos.getX(gr.vlo), z0 = pos.getZ(gr.vlo), x1 = pos.getX(gr.vhi), z1 = pos.getZ(gr.vhi);
    const L = Math.hypot(x1 - x0, z1 - z0);
    if (L < 1) continue;
    const dx = (x1 - x0) / L, dz = (z1 - z0) / L;
    let nx = dz, nz = -dx;
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    if (inPoly(b.footprint, mx + nx * 0.15, mz + nz * 0.15)) { nx = -nx; nz = -nz; }
    const iv = gr.tris.sort((p, q) => p[0] - q[0]).reduce<number[][]>((acc, t) => {
      const l = acc[acc.length - 1];
      if (l && t[0] <= l[1] + 0.05) l[1] = Math.max(l[1], t[1]); else acc.push([t[0], t[1]]);
      return acc;
    }, []);
    out.push({ bi: gr.bi, lo: gr.lo, wl, top: gr.top, fac: gr.fac > 0.5, ox: x0, oz: z0, dx, dz, nx, nz, yOff: pos.getY(gr.vlo) - uv.getY(gr.vlo), iv });
  }
  return out;
}

interface Slot { door: boolean; u: number; sill: number; cw: number; cell: number }

interface BCtx { remiza: boolean; eave: number; seedI: number; nFloors: number; lkWin: boolean; wn0: number; wn1: number; dmode: number; lfLen: number }

/** window and door slots of one wall plane (port of the shader opening logic) */
function wallSlots(g: WallGroup, c: BCtx, doorHole: boolean): Slot[] {
  const out: Slot[] = [];
  const wl = g.wl, nc = Math.floor(wl / CELL), fac = g.fac;
  const inWall = wl >= 2.5 && nc >= 1;
  const stdCentre = (cu: number) => 0.5 * (wl - nc * CELL) + (cu + 0.5) * CELL;
  let prob = fac ? 0.92 : 0.3;
  const lkWall = c.lkWin && fac && Math.abs(wl - c.lfLen) < 0.06;
  let cellsG = 0, cells1 = 0, cellDoor = -1, door = inWall && fac && !c.lkWin;
  let doorCentre = 0, doorCw = CELL;
  if (!c.lkWin) { if (door) doorCentre = stdCentre(Math.floor(nc * 0.5)); }
  else {
    const dOn = c.dmode >= 1 && c.dmode <= 3;
    if (lkWall) {
      prob = 1;
      cellsG = Math.max(c.wn0, 0) + (dOn ? 1 : 0);
      cells1 = c.wn1 >= 0.5 && c.wn1 === c.wn0 && dOn ? cellsG : Math.max(c.wn1, 0);
      cellDoor = !dOn ? -1 : c.dmode === 1 ? 0 : c.dmode === 3 ? cellsG - 1 : Math.floor(cellsG * 0.5);
      doorCw = wl / Math.max(cellsG, 1);
      door = dOn && cellDoor >= 0 && cellDoor < cellsG;
      doorCentre = (cellDoor + 0.5) * doorCw;
    } else {
      door = c.dmode === 4 && fac && inWall && wl < c.lfLen - 0.5;
      if (door) doorCentre = stdCentre(Math.floor(nc * 0.5));
    }
  }
  if (door && doorHole && doorCw >= MIN_CELL && DOOR_H <= g.top + 0.02) out.push({ door: true, u: doorCentre, sill: 0, cw: doorCw, cell: -1 });
  for (let fl = 0; fl < 2; fl++) {
    const sill = fl === 0 ? (c.remiza ? 1.3 : 0.9) : 3.65;
    let nF = nc, cw = CELL, inF = inWall;
    if (lkWall) { nF = fl === 0 ? cellsG : cells1; cw = wl / Math.max(nF, 1); inF = nF > 0.5 && wl >= 2.5; }
    if (!inF || (!(lkWall && fl === 1) && sill + 1.4 > c.eave - 0.25)) continue;
    if (fl === 1 && (c.nFloors > 0.5 ? c.nFloors < 1.5 : c.eave < 5.4)) continue;
    if (cw < MIN_CELL || sill + WIN_H + 0.06 > g.top + 0.02) continue;
    for (let cu = 0; cu < nF; cu++) {
      const doorCell = fl === 0 && door && (lkWall ? cu === cellDoor : cu === Math.floor(nc * 0.5));
      if (doorCell) continue;
      if (hwin(cu, fl, fac ? 1 : 0, c.seedI) > prob) continue;
      out.push({ door: false, u: lkWall ? (cu + 0.5) * cw : stdCentre(cu), sill, cw, cell: cu + fl * 32 });
    }
  }
  return out;
}

const FRAME_WHITE = 0xf0eee8, FRAME_BROWN = 0x7a5c42;
const DOOR_COL = [0x5a3a22, 0x2e523b, 0xb8b6b0, 0x304261];

export interface DetailOpts { all: boolean; terrain: (x: number, z: number) => number; hasPorch: (b: BuildingInfo) => boolean; plain: boolean[]; lf: Float32Array; isRemiza: (b: BuildingInfo) => boolean }

function covered(iv: number[][], u0: number, u1: number): boolean {
  for (const s of iv) if (u0 >= s[0] - 0.02 && u1 <= s[1] + 0.02) return true;
  return false;
}

/** Daytime window reflection shared by the walls shader (low / medium cutouts) and the glass geometry: hazy horizon sky above, dark treeline /
 *  neighbouring walls below with a wobbling boundary, desaturated, different phase per window (s in 0..1). No flat blue, no mirror. */
export const GLASS_GLSL = /* glsl */`
vec3 glassRefl(vec3 Rw, float s){
  float t = clamp(Rw.y, 0.0, 1.0);
  vec3 sky = mix(vec3(0.50, 0.56, 0.62), vec3(0.30, 0.43, 0.64), pow(t, 0.6));
  sky = mix(sky, vec3(0.78, 0.80, 0.82), smoothstep(0.55, 0.9, sin(Rw.x * 4.0 + s * 9.0) * 0.5 + 0.5) * 0.35 * smoothstep(0.1, 0.5, t));   // a hint of cloud
  float edge = 0.03 + 0.10 * sin(Rw.x * 5.0 + s * 6.0) + 0.06 * sin(Rw.z * 9.0 + s * 3.0);
  float sur = 1.0 - smoothstep(edge - 0.07, edge + 0.09, Rw.y);
  vec3 env = mix(vec3(0.12, 0.15, 0.10), vec3(0.30, 0.30, 0.29), 0.5 + 0.5 * sin(Rw.x * 7.0 + s * 5.0 + Rw.z * 3.0));
  vec3 c = mix(sky, env, sur);
  return mix(vec3(dot(c, vec3(0.333))), c, 0.85);
}
`;

export function buildHouseDetails(walls: THREE.BufferGeometry | undefined, roofs: THREE.BufferGeometry | undefined, infos: BuildingInfo[], o: DetailOpts): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'houseDetail';
  const M = new Mesher(), GL = new Mesher();
  if (walls) windows(walls, infos, o, M, GL);
  if (roofs) eaves(roofs, infos, o, M);
  const solid = M.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 }), 'houseDetail', true);
  if (solid) grp.add(solid);
  // dielectric pane over a dark neutral room (vertex colour); the daytime reflection (fresnel, per-window phase) is added as emission
  const gmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.12, metalness: 0 });
  gmat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLASS_GLSL)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec3 Vv = normalize(vViewPosition);
          float ndv = clamp(abs(dot(normal, Vv)), 0.0, 1.0);
          vec3 Rw = inverseTransformDirection(reflect(-Vv, normal), viewMatrix);
          float s = fract(sin(dot(vColor.rg, vec2(12.9898, 78.233)) + vColor.b * 37.7) * 43758.5453);
          float fr = 0.05 + 0.95 * pow(1.0 - ndv, 4.0);
          totalEmissiveRadiance += glassRefl(Rw, s) * (0.36 + 0.9 * fr) * (0.85 + 0.3 * s);
        }`);
  };
  gmat.customProgramCacheKey = () => 'houseglass1';
  const glass = GL.mesh(gmat, 'glass', false);
  if (glass) grp.add(glass);
  return grp;
}

function windows(walls: THREE.BufferGeometry, infos: BuildingInfo[], o: DetailOpts, M: Mesher, GL: Mesher) {
  for (const g of wallGroups(walls, infos)) {
    const b = infos[g.bi], lk = b.look;
    if (!lk || b.source === 'construction') continue;
    const remiza = o.isRemiza(b), farm = o.plain[g.bi];
    if (!o.all && !remiza) continue;
    const h = hashStr(b.id || String(b.i));
    const wn = lk.windows, lay = !!wn && wn.length > 0 && o.lf[g.bi] > 2.5;
    const c: BCtx = {
      remiza, eave: b.eave > 0 ? b.eave : 3, seedI: (h >>> 12) % 1000, nFloors: Math.min(Math.max(lk.storeys ?? b.floors ?? 0, 0), 3),
      lkWin: lay, wn0: lay ? wn![0] : -1, wn1: lay && wn!.length > 1 ? wn![1] : -1, dmode: lay && lk.door ? DOOR_MODE[lk.door] ?? 0 : 0, lfLen: o.lf[g.bi],
    };
    const doorHole = !remiza && !o.hasPorch(b);
    const wallHex = hexOf(lk.wall?.rgb, 0xe8e6de);
    const brown = ((h >>> 5) % 100) < 40;
    const frameHex = lk.frames ? hexOf(lk.frames) : brown ? FRAME_BROWN : FRAME_WHITE;
    const casing = lk.wall?.accent ? hexOf(lk.wall.accent) : shade(wallHex, 0.97);
    const reveal = shade(wallHex, 0.72);
    const dens = 0.3 + (((h >>> 22) % 100) / 100) * 0.6;
    const doorHex = remiza ? 0xb5332e : DOOR_COL[(h >>> 27) % 4];
    const wy = g.yOff;
    for (const s of wallSlots(g, c, doorHole)) {
      const hw = WIN_HW;
      if (!covered(g.iv, g.lo + s.u - hw - 0.08, g.lo + s.u + hw + 0.08)) continue;
      const f = new Fr(g.ox + g.dx * s.u, g.oz + g.dz * s.u, g.dx, g.dz, g.nx, g.nz, wy);
      if (s.door) {
        const R = 0.2, T = 0.07, y1 = DOOR_H;
        M.quad(f.p(-hw, 0, 0), f.p(-hw, 0, -R), f.p(-hw, y1, -R), f.p(-hw, y1, 0), f.d, reveal);
        M.quad(f.p(hw, 0, 0), f.p(hw, 0, -R), f.p(hw, y1, -R), f.p(hw, y1, 0), NEG(f.d), reveal);
        M.quad(f.p(-hw, y1, 0), f.p(hw, y1, 0), f.p(hw, y1, -R), f.p(-hw, y1, -R), [0, -1, 0], reveal);
        M.quad(f.p(-hw, 0, 0), f.p(hw, 0, 0), f.p(hw, 0, -R), f.p(-hw, 0, -R), [0, 1, 0], 0x8a8984);   // threshold
        const fh = remiza ? 0xb5332e : frameHex;
        // door frame set back a little, leaf behind it
        box(M, f, -hw, -hw + T, 0, y1, -0.1, -0.05, fh); box(M, f, hw - T, hw, 0, y1, -0.1, -0.05, fh); box(M, f, -hw, hw, y1 - T, y1, -0.1, -0.05, fh);
        M.quad(f.p(-hw + T, 0, -0.13), f.p(hw - T, 0, -0.13), f.p(hw - T, y1 - T, -0.13), f.p(-hw + T, y1 - T, -0.13), f.n, doorHex);
        for (const [a, bb] of [[0.25, 1.0], [1.2, 2.0]]) M.quad(f.p(-0.45, a, -0.115), f.p(0.45, a, -0.115), f.p(0.45, bb, -0.115), f.p(-0.45, bb, -0.115), f.n, shade(doorHex, 0.78));
        box(M, f, 0.38, 0.42, 1.0, 1.04, -0.13, -0.06, 0xc8b068);                       // handle
        for (const sx of [-1, 1]) box(M, f, sx * (hw + 0.045) - 0.045, sx * (hw + 0.045) + 0.045, 0, y1 + 0.09, 0, 0.025, casing);   // casing
        box(M, f, -hw - 0.09, hw + 0.09, y1, y1 + 0.09, 0, 0.025, casing);
        const tg = o.terrain(f.p(0, 0, 0.3)[0], f.p(0, 0, 0.3)[2]) - b.ground;
        box(M, f, -hw - 0.2, hw + 0.2, Math.min(0, tg) - 0.25, Math.max(0.17, tg + 0.14), 0, 0.42, 0x9a9893, 0xb0aea8);   // step
        continue;
      }
      const y0 = s.sill - 0.02, y1 = s.sill + 1.42, R = farm ? 0.12 : 0.2;
      // reveal (jambs, head, bottom)
      M.quad(f.p(-hw, y0, 0), f.p(-hw, y0, -R), f.p(-hw, y1, -R), f.p(-hw, y1, 0), f.d, reveal);
      M.quad(f.p(hw, y0, 0), f.p(hw, y0, -R), f.p(hw, y1, -R), f.p(hw, y1, 0), NEG(f.d), reveal);
      M.quad(f.p(-hw, y1, 0), f.p(hw, y1, 0), f.p(hw, y1, -R), f.p(-hw, y1, -R), [0, -1, 0], shade(wallHex, 0.55));
      M.quad(f.p(-hw, y0, 0), f.p(hw, y0, 0), f.p(hw, y0, -R), f.p(-hw, y0, -R), [0, 1, 0], shade(wallHex, 0.9));
      const zf = -R + 0.07, T = farm ? 0.06 : 0.07, fc = farm ? shade(frameHex, 0.85) : frameHex;
      // glass in four panes (farm: two), dark room or curtains, set slightly behind the frame
      const curtain = hwin(s.cell, 5, g.bi, c.seedI) < dens * 0.5;
      const cream = shade(0xe8dcc0, 0.55 + 0.45 * hwin(s.cell, 9, g.bi, c.seedI));
      const cx0 = -hw + T, cx1 = hw - T, cy0 = y0 + T, cy1 = y1 - T, mx = 0, my = (y0 + y1) / 2;
      const panes = farm ? [[cx0, cx1, cy0, my - 0.02], [cx0, cx1, my + 0.02, cy1]] : [[cx0, mx - 0.02, cy0, my - 0.02], [mx + 0.02, cx1, cy0, my - 0.02], [cx0, mx - 0.02, my + 0.02, cy1], [mx + 0.02, cx1, my + 0.02, cy1]];
      for (const p of panes) {
        const top = p[2] > my;
        const wv = hwin(s.cell, 13, g.bi, c.seedI), wt = hwin(s.cell, 17, g.bi, c.seedI);
        const room = shade((wt < 0.5 ? 0x1c1d1f : 0x1f1e1c), 0.7 + 0.8 * wv);   // dark neutral interior, slightly cool or warm per window
        const col = curtain ? (top ? shade(cream, 0.7) : shade(cream, 0.85)) : top ? room : shade(room, 1.25);
        GL.quad(f.p(p[0], p[2], zf - 0.02), f.p(p[1], p[2], zf - 0.02), f.p(p[1], p[3], zf - 0.02), f.p(p[0], p[3], zf - 0.02), f.n, col);
      }
      // frame bars (flat) and mullions
      M.quad(f.p(-hw, y0, zf), f.p(hw, y0, zf), f.p(hw, y0 + T, zf), f.p(-hw, y0 + T, zf), f.n, fc);
      M.quad(f.p(-hw, y1 - T, zf), f.p(hw, y1 - T, zf), f.p(hw, y1, zf), f.p(-hw, y1, zf), f.n, fc);
      M.quad(f.p(-hw, y0, zf), f.p(-hw + T, y0, zf), f.p(-hw + T, y1, zf), f.p(-hw, y1, zf), f.n, fc);
      M.quad(f.p(hw - T, y0, zf), f.p(hw, y0, zf), f.p(hw, y1, zf), f.p(hw - T, y1, zf), f.n, fc);
      M.quad(f.p(-hw + T, my - 0.02, zf + 0.01), f.p(hw - T, my - 0.02, zf + 0.01), f.p(hw - T, my + 0.02, zf + 0.01), f.p(-hw + T, my + 0.02, zf + 0.01), f.n, fc);
      if (!farm) M.quad(f.p(-0.02, y0 + T, zf + 0.01), f.p(0.02, y0 + T, zf + 0.01), f.p(0.02, y1 - T, zf + 0.01), f.p(-0.02, y1 - T, zf + 0.01), f.n, fc);
      // inner frame lip (gives the frame some depth) and outer sill
      box(M, f, -hw, hw, y0, y0 + T, zf, zf + 0.03, fc);
      if (!farm) {
        for (const sx of [-1, 1]) box(M, f, sx * (hw + 0.04) - 0.04, sx * (hw + 0.04) + 0.04, y0 - 0.05, y1 + 0.08, 0, 0.025, casing);
        box(M, f, -hw - 0.08, hw + 0.08, y1, y1 + 0.08, 0, 0.025, casing);
        box(M, f, -hw - 0.1, hw + 0.1, y0 - 0.06, y0, 0, 0.09, 0xb4b1a9, 0xcfccc4);
      } else box(M, f, -hw - 0.04, hw + 0.04, y0 - 0.05, y0, 0, 0.05, 0x9a9890);
    }
  }
}

function eaves(roofs: THREE.BufferGeometry, infos: BuildingInfo[], o: DetailOpts, M: Mesher) {
  const P = roofs.getAttribute('position'), B = roofs.getAttribute('aBuilding'), idx = roofs.index;
  const tri = (idx ? idx.count : P.count) / 3;
  const vi = (t: number, k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  const by = new Map<number, number[][]>();
  for (let t = 0; t < tri; t++) {
    const a = vi(t, 0), b = vi(t, 1), c = vi(t, 2), bi = Math.round(B.getX(a));
    let l = by.get(bi); if (!l) by.set(bi, (l = []));
    l.push([P.getX(a), P.getY(a), P.getZ(a), P.getX(b), P.getY(b), P.getZ(b), P.getX(c), P.getY(c), P.getZ(c)]);
  }
  const roofY = (ts: number[][], x: number, z: number): number | null => {
    let best: number | null = null;
    for (const t of ts) {
      const d = (t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((t[5] - t[8]) * (x - t[6]) + (t[6] - t[3]) * (z - t[8])) / d;
      const l2 = ((t[8] - t[2]) * (x - t[6]) + (t[0] - t[6]) * (z - t[8])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
      const y = l1 * t[1] + l2 * t[4] + l3 * t[7];
      if (best === null || y > best) best = y;
    }
    return best;
  };
  for (const [bi, ts] of by) {
    const b = infos[bi];
    if (!b || !b.look || (!o.all && !o.isRemiza(b)) || o.plain[bi] || b.footprint.length < 3 || b.source === 'construction') continue;
    const fp = b.footprint, n = fp.length;
    const h = hashStr(b.id || String(b.i));
    const roofHex = shade(hexOf(b.look.roof?.rgb, 0x5e6266), 0.9);
    const trim = [0xf0eee8, 0x6b4a33, shade(roofHex, 0.8), 0xdedcd4][(h >>> 3) % 4];
    let ymin = Infinity;
    for (const t of ts) ymin = Math.min(ymin, t[1], t[4], t[7]);
    const others = infos.filter((q, i) => i !== bi && Math.hypot(q.footprint[0][0] - fp[0][0], q.footprint[0][1] - fp[0][1]) < 60);
    const hitsOther = (x: number, z: number) => others.some((q) => inPoly(q.footprint, x, z));
    interface E { a: [number, number]; len: number; dx: number; dz: number; nx: number; nz: number; eave: boolean; oo: number; yE: number; s: number }
    const es: E[] = [];
    for (let i = 0; i < n; i++) {
      const a = fp[i], c = fp[(i + 1) % n], len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const dx = (c[0] - a[0]) / (len || 1), dz = (c[1] - a[1]) / (len || 1);
      let nx = dz, nz = -dx;
      const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2;
      if (inPoly(fp, mx + nx * 0.15, mz + nz * 0.15)) { nx = -nx; nz = -nz; }
      let eave = false, oo = 0, yE = 0, s = 0;
      if (len >= 1.5) {
        const yIn = roofY(ts, mx - nx * 0.3, mz - nz * 0.3);
        if (yIn !== null && yIn - ymin < 0.9) {
          let d = 0, yy = yIn;
          for (let k = 0; k <= 14; k++) { const y = roofY(ts, mx + nx * k * 0.05, mz + nz * k * 0.05); if (y === null) break; d = k * 0.05; yy = y; }
          if (d >= 0.65) { eave = false; } else { eave = true; oo = d; yE = yy; s = Math.max(0, (yIn - yy) / (0.3 + d)); }
        }
      }
      es.push({ a: a as [number, number], len, dx, dz, nx, nz, eave, oo, yE, s });
    }
    const L = 0.4;
    for (let i = 0; i < n; i++) {
      const e = es[i];
      if (!e.eave) continue;
      const prev = es[(i + n - 1) % n], next = es[(i + 1) % n];
      const ext = e.oo < 0.12 ? L : 0;                       // roof edge flush with the wall: add an overhang along the slope
      const t0 = prev.eave ? -(e.oo + ext) : 0, t1 = e.len + (next.eave ? e.oo + ext : 0);
      const mid = e.len / 2;
      const pt = (t: number, off: number) => [e.a[0] + e.dx * t + e.nx * off, e.a[1] + e.dz * t + e.nz * off];
      const oo = e.oo + ext, yE = e.yE - e.s * ext;
      // do not poke into neighbours
      if (hitsOther(...(pt(mid, oo + 0.25) as [number, number])) || hitsOther(...(pt(Math.max(t0, 0), oo + 0.25) as [number, number])) || hitsOther(...(pt(Math.min(t1, e.len), oo + 0.25) as [number, number]))) continue;
      const Q = (t: number, off: number, y: number) => [e.a[0] + e.dx * t + e.nx * off, y, e.a[1] + e.dz * t + e.nz * off];
      if (ext > 0) {
        // roof overhang: slope continuation (mitred where the neighbour is an eave too), soffit below
        const m0 = prev.eave ? -(e.oo + ext) : 0, m1 = e.len + (next.eave ? e.oo + ext : 0);
        const th = 0.045;
        const A0 = Q(0, e.oo, e.yE), A1 = Q(e.len, e.oo, e.yE), B1 = Q(m1, oo, yE), B0 = Q(m0, oo, yE);
        M.quad(A0, A1, B1, B0, [e.nx * e.s * 0.7, 1, e.nz * e.s * 0.7], roofHex);
        M.quad(Q(0, e.oo, e.yE - th), Q(e.len, e.oo, e.yE - th), Q(m1, oo, yE - th), Q(m0, oo, yE - th), [0, -1, 0], 0xdad8d0);
      }
      const x0 = t0, x1 = t1;
      // fascia + gutter along the eave line
      M.quad(Q(x0, oo, yE - 0.16), Q(x1, oo, yE - 0.16), Q(x1, oo, yE + 0.01), Q(x0, oo, yE + 0.01), [e.nx, 0, e.nz], trim);
      const gcol = (h >>> 8) % 3 === 0 ? 0xe4e2dc : (h >>> 8) % 3 === 1 ? shade(roofHex, 0.85) : 0x5a4636;
      // gutter as a box in the wall frame
      const ff = new Fr(e.a[0], e.a[1], e.dx, e.dz, e.nx, e.nz, yE - 0.27);
      box(M, ff, x0, x1, 0, 0.11, oo - 0.005, oo + 0.1, gcol, shade(gcol, 0.55));
      // downpipes at the ends of long eave edges (one at the short ones)
      const pipes = e.len > 9 ? [0.18, e.len - 0.18] : [e.len - 0.18];
      for (const tp of pipes) {
        const pe = pt(tp, 0.05);
        if (hitsOther(pe[0], pe[1])) continue;
        const yTop = yE - 0.27, yBot = o.terrain(pe[0], pe[1]) - 0.05;
        if (yTop - yBot < 1) continue;
        const pf = new Fr(e.a[0] + e.dx * tp, e.a[1] + e.dz * tp, e.dx, e.dz, e.nx, e.nz, yBot);
        box(M, pf, -0.035, 0.035, 0, yTop - yBot, 0.015, 0.085, gcol);
        // short elbow back to the gutter outlet
        if (oo > 0.1) box(M, pf, -0.03, 0.03, yTop - yBot - 0.07, yTop - yBot, 0.015, oo + 0.06, gcol);
        box(M, pf, -0.045, 0.045, 0, 0.12, 0.01, 0.1, gcol);   // shoe
      }
    }
  }
}

