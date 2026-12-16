import * as THREE from 'three';
import { mulberry32 } from './gfx';
import { FolBuilder, CELL, type RGB } from './foliage';

// Procedural tree skeletons + leaf cards in unit space (x,z in crown radii, y in tree heights). The instance matrix scales them to
// the lidar crown; leaf cards are sized in metres (see foliage.ts). Every LOD is a subset of the same card list, so LODs look alike.
const V3 = THREE.Vector3;
const NOM_R = 3, NOM_H = 11;                       // nominal metres, to turn unit-space directions into card orientations
const LOD_KEEP = [1, 0.34, 0.12], LOD_SIZE = [1, 1.55, 2.5];
const smooth = (a: number, b: number, x: number) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

export interface DecSpec {
  seed: number; cells: number[]; y0: number; y1: number; rad: number; main: number; fill: number; cardW: number; cardH: number;
  base: RGB; tip: RGB; bark: RGB; trunkR: number; droop: number; leader: number; lump: number; barkLayer: 0 | 1; branchLen: number;
}
export const SPECS: Record<string, DecSpec> = {
  lime:  { seed: 1, cells: [0, 0, 1], y0: 0.3, y1: 0.98, rad: 0.98, main: 7, fill: 120, cardW: 1.5, cardH: 1.6, base: [0.87, 1.04, 0.70], tip: [0.87, 0.98, 0.39], bark: [1.0, 0.95, 0.9], trunkR: 0.05, droop: 0.15, leader: 0, lump: 0.14, barkLayer: 0, branchLen: 0.85 },
  birch: { seed: 2, cells: [1, 1, 0], y0: 0.3, y1: 0.99, rad: 0.78, main: 6, fill: 85, cardW: 1.3, cardH: 1.7, base: [1.09, 1.29, 0.70], tip: [1.09, 1.26, 0.48], bark: [2.7, 2.6, 2.4], trunkR: 0.032, droop: 0.3, leader: 0.9, lump: 0.1, barkLayer: 0, branchLen: 0.8 },
  oak:   { seed: 3, cells: [0, 0, 1], y0: 0.26, y1: 0.97, rad: 1.0, main: 7, fill: 110, cardW: 1.6, cardH: 1.6, base: [0.64, 0.81, 0.48], tip: [0.77, 0.87, 0.36], bark: [0.8, 0.76, 0.72], trunkR: 0.065, droop: 0.05, leader: 0, lump: 0.28, barkLayer: 0, branchLen: 0.9 },
  fruit: { seed: 4, cells: [1, 7, 0], y0: 0.2, y1: 0.96, rad: 0.95, main: 6, fill: 70, cardW: 1.3, cardH: 1.4, base: [1.15, 1.37, 0.78], tip: [1.09, 1.29, 0.59], bark: [0.9, 0.82, 0.78], trunkR: 0.045, droop: 0.2, leader: 0, lump: 0.2, barkLayer: 0, branchLen: 0.8 },
  pine:  { seed: 5, cells: [3, 3, 3], y0: 0.5, y1: 0.99, rad: 0.95, main: 6, fill: 64, cardW: 2.8, cardH: 2.8, base: [0.78, 0.94, 0.64], tip: [0.88, 1.0, 0.58], bark: [1.5, 0.9, 0.7], trunkR: 0.034, droop: 0.1, leader: 0.9, lump: 0.18, barkLayer: 1, branchLen: 0.85 },
};

interface Card { p: THREE.Vector3; d: THREE.Vector3; size: number; cell: number; c: RGB; n: THREE.Vector3; roll: number }

export function genBroadleaf(spec: DecSpec, variant: number, lod: 0 | 1 | 2, dense = 1): THREE.BufferGeometry {
  const rnd = mulberry32(spec.seed * 977 + variant * 131 + 13);
  const { y0, y1, rad } = spec, yc = (y0 + y1) / 2, hc = (y1 - y0) / 2;
  const ell = (y: number) => Math.sqrt(Math.max(1 - ((y - yc) / hc) ** 2, 0.04)) * rad;
  const rho = (p: THREE.Vector3) => Math.hypot(p.x / rad, (p.y - yc) / hc, p.z / rad);
  const crownN = (p: THREE.Vector3) => new V3(p.x / (rad * rad), (p.y - yc) / (hc * hc) * 0.5 + 0.18, p.z / (rad * rad)).normalize();
  const limbs: { pts: THREE.Vector3[]; r0: number; r1: number; lvl: number }[] = [];
  const cards: Card[] = [];
  const meters = (d: THREE.Vector3) => new V3(d.x * NOM_R, d.y * NOM_H, d.z * NOM_R).normalize();
  const addCluster = (P: THREE.Vector3, d: THREE.Vector3, n: number, spread: number) => {
    for (let k = 0; k < n; k++) {
      const dm = meters(d).add(new V3(rnd() - 0.5, (rnd() - 0.5) * 0.8, rnd() - 0.5).multiplyScalar(spread));
      dm.y -= spec.droop * (0.4 + rnd() * 0.6); dm.normalize();
      const p = P.clone().add(new V3(rnd() - 0.5, (rnd() - 0.5) * 0.5, rnd() - 0.5).multiplyScalar(0.07));
      pushCard(p, dm);
    }
  };
  const pushCard = (p: THREE.Vector3, dm: THREE.Vector3) => {
    const r = rho(p), n = crownN(p);
    const ao = (0.4 + 0.6 * smooth(0.1, 0.95, r)) * (0.74 + 0.26 * Math.min(Math.max((p.y - y0) / (y1 - y0), 0), 1));
    const tp = Math.min(Math.max(n.y * 0.9 + (rnd() - 0.5) * 0.3, 0), 1);
    const c: RGB = [0, 1, 2].map((i) => (spec.base[i] + (spec.tip[i] - spec.base[i]) * tp) * ao * (0.94 + rnd() * 0.12)) as RGB;
    cards.push({ p, d: dm, size: 0.8 + rnd() * 0.5, cell: spec.cells[Math.floor(rnd() * spec.cells.length)], c, n, roll: rnd() * 6.28 });
  };

  // trunk
  const jx = (rnd() - 0.5) * 0.05, jz = (rnd() - 0.5) * 0.05;
  const top = spec.leader ? y1 * spec.leader : y0 + (y1 - y0) * 0.25;
  const trunkPts = [new V3(0, -0.03, 0), new V3(jx * 0.5, y0 * 0.4, jz * 0.5), new V3(jx, y0 * 0.8, jz), new V3(jx * 1.2, top * 0.7 + y0 * 0.3, jz * 1.2), new V3(jx * 0.6, top, jz * 0.6)];
  limbs.push({ pts: trunkPts, r0: spec.trunkR, r1: spec.trunkR * (spec.leader ? 0.25 : 0.45), lvl: 0 });
  const trunkAt = (y: number) => new V3(jx * Math.min(y / y0, 1.2), y, jz * Math.min(y / y0, 1.2));

  for (let b = 0; b < spec.main; b++) {
    const az = b * 2.399 + rnd() * 0.5, u = (b + 0.5) / spec.main;
    const sy = y0 + (y1 - y0) * (0.04 + 0.5 * u), ey = Math.min(sy + (0.1 + 0.3 * (1 - u)) * hc * 1.2, y1 - 0.02);
    let len = ell(ey) * spec.branchLen * (0.8 + rnd() * 0.25);
    const dx = Math.cos(az), dz = Math.sin(az);
    const mk = (l: number) => [trunkAt(sy), new V3(dx * l * 0.45, sy + (ey - sy) * 0.45, dz * l * 0.45).add(new V3(jx, 0, jz)), new V3(dx * l, ey - spec.droop * 0.03 * hc, dz * l)];
    let pts = mk(len);
    for (let i = 0; i < 4 && rho(pts[2]) > 0.95; i++) pts = mk(len *= 0.9);
    limbs.push({ pts, r0: spec.trunkR * 0.5 * (1 - 0.3 * u), r1: spec.trunkR * 0.1, lvl: 1 });
    const dEnd = pts[2].clone().sub(pts[1]).normalize(), dMid = pts[1].clone().sub(pts[0]).normalize();
    addCluster(pts[2], dEnd, 4, 0.8);
    addCluster(pts[1], dMid.clone().lerp(dEnd, 0.5), 3, 1.0);
    for (const sd of [-1, 1]) {
      const a2 = az + sd * (0.7 + rnd() * 0.4), l2 = len * (0.42 + rnd() * 0.2);
      const s0 = pts[1].clone(), s1 = s0.clone().add(new V3(Math.cos(a2) * l2 * 0.5, 0.05 * hc, Math.sin(a2) * l2 * 0.5)), s2 = s0.clone().add(new V3(Math.cos(a2) * l2, 0.1 * hc - spec.droop * 0.02, Math.sin(a2) * l2));
      if (rho(s2) > 1.0) continue;
      limbs.push({ pts: [s0, s1, s2], r0: spec.trunkR * 0.16, r1: spec.trunkR * 0.05, lvl: 2 });
      addCluster(s2, s2.clone().sub(s0).normalize(), 3, 0.9);
    }
  }
  // interior / surface fill so the crown has no see-through holes
  const nFill = Math.round(spec.fill * dense);
  for (let i = 0; i < nFill; i++) {
    const th = rnd() * 6.283, cy = rnd() * 2 - 1, sr = Math.sqrt(1 - cy * cy), rr = 0.4 + 0.6 * Math.pow(rnd(), 0.55);
    const wob = 1 + spec.lump * (Math.sin(th * 3 + cy * 4 + variant) * 0.5 + (rnd() - 0.5));
    const p = new V3(Math.cos(th) * sr * rr * rad * wob, yc + cy * rr * hc * wob, Math.sin(th) * sr * rr * rad * wob);
    pushCard(p, meters(new V3(p.x / rad, (p.y - yc) / hc * 0.8, p.z / rad)).add(new V3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(0.9)).normalize());
  }

  // ---- emit (LOD subsets) ----
  const B = new FolBuilder();
  for (const l of limbs) {
    if (lod >= 1 && l.lvl === 2) continue;
    if (lod >= 2 && l.lvl === 1) continue;
    B.limb(l.pts, l.r0, l.r1, spec.bark, lod === 0 ? (l.lvl === 0 ? 7 : 5) : lod === 1 ? 5 : 4, spec.barkLayer, l.lvl === 0 ? 1.7 : 1);
  }
  const order = cards.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(mulberry32(i * 7 + variant)() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const keep = Math.max(Math.round(cards.length * LOD_KEEP[lod]), 12);
  for (const ci of order.slice(0, keep)) {
    const c = cards[ci];
    const helper = Math.abs(c.d.y) > 0.9 ? new V3(1, 0, 0) : new V3(0, 1, 0);
    const uAx = new V3().crossVectors(c.d, helper).normalize().applyAxisAngle(c.d, c.roll);
    B.card(c.p, uAx, c.d, spec.cardW * c.size * LOD_SIZE[lod], spec.cardH * c.size * LOD_SIZE[lod], 0.08, c.cell, c.n, c.c);
  }
  return B.geometry();
}

/** Spruce: whorls of drooping branch cards (two crossed cards per branch), thin trunk below. */
export function genSpruce(variant: number, lod: 0 | 1 | 2): THREE.BufferGeometry {
  const rnd = mulberry32(variant * 311 + 29);
  const B = new FolBuilder();
  const bark: RGB = [0.8, 0.7, 0.65];
  B.limb([new V3(0, -0.03, 0), new V3(0.004, 0.2, 0), new V3(0, 0.6, 0.004), new V3(0, 0.93, 0)], 0.05, 0.006, bark, lod === 0 ? 7 : 5, 1, 1.5);
  const whorls = [19, 12, 8][lod], per = [9, 6, 5][lod];
  const y0 = 0.1, sz = [1, 1.35, 1.8][lod];
  for (let t = 0; t < whorls; t++) {
    const f = t / (whorls - 1), y = y0 + f * 0.86;
    const len = Math.max((1 - f) * 0.98 + 0.05, 0.08) * (0.92 + rnd() * 0.14);
    const rot = rnd() * 6.28;
    for (let b = 0; b < per; b++) {
      const a = rot + (b + rnd() * 0.5) / per * 6.283, ca = Math.cos(a), sa = Math.sin(a);
      const droop = len * 0.22 * 0.4 * (1 - f * 0.4);
      const root = new V3(ca * 0.02, y, sa * 0.02), tip = new V3(ca * len, y - droop, sa * len);
      const ao = (0.62 + 0.38 * Math.min(1, 0.3 + f * 0.9)) * (0.9 + rnd() * 0.2);
      const c: RGB = [0.92 * ao, 1.1 * ao, 0.86 * ao];
      const n = new V3(ca * 0.55, 0.8, sa * 0.55).normalize();
      for (let k = 0; k < (lod === 2 ? 1 : 2); k++) {
        const roll = k === 0 ? 0 : 0.7 * (b % 2 ? 1 : -1);
        const w = len * 0.68 * sz * (k ? 0.85 : 1);
        const perp = new V3(-sa, 0, ca);
        const lift = new V3(0, Math.sin(roll) * w * 0.12, 0);
        const side = perp.clone().multiplyScalar(w * Math.cos(roll));
        const r2 = root.clone(), t2 = tip.clone();
        B.quad(r2.clone().sub(side).add(lift), r2.clone().add(side).sub(lift), t2.clone().sub(side.clone().multiplyScalar(0.12)), t2.clone().add(side.clone().multiplyScalar(0.12)), CELL.spruce, n, c);
      }
    }
  }
  // crown tip
  const tc: RGB = [0.8, 1.05, 0.85];
  for (let k = 0; k < 3; k++) {
    const a = k * 2.1 + variant, up = new V3(0.05 * Math.cos(a), 1.02, 0.05 * Math.sin(a)), s = new V3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(0.07 * sz);
    B.quad(new V3(0, 0.82, 0).sub(s), new V3(0, 0.82, 0).add(s), up.clone().sub(s.clone().multiplyScalar(0.1)), up.clone().add(s.clone().multiplyScalar(0.1)), CELL.spruce, new V3(Math.cos(a) * 0.4, 0.9, Math.sin(a) * 0.4).normalize(), tc);
  }
  return B.geometry();
}

/** Foliage-card volumes for clipped hedges, thuja cones and shrubs; unit space scaled by the instance (w, h, w), card sizes in metres. */
export function genHedgeKind(kind: 'hedge' | 'thuja' | 'shrub'): THREE.BufferGeometry {
  const rnd = mulberry32(kind === 'hedge' ? 5 : kind === 'thuja' ? 9 : 13);
  const B = new FolBuilder();
  const up = new V3(0, 1, 0);
  const put = (p: THREE.Vector3, out: THREE.Vector3, tang: THREE.Vector3, w: number, h: number, cell: number, tilt: number, ao: number, tint: RGB, upBias = 0.3) => {
    const vAx = up.clone().multiplyScalar(1 - tilt * 0.4).addScaledVector(out, tilt).add(new V3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(0.35)).normalize();
    const uAx = tang.clone().addScaledVector(vAx, -tang.dot(vAx)).normalize().applyAxisAngle(vAx, (rnd() - 0.5) * 0.6);
    const n = out.clone().multiplyScalar(1 - upBias).addScaledVector(up, upBias).normalize();
    const c: RGB = [tint[0] * ao * (0.85 + rnd() * 0.3), tint[1] * ao * (0.85 + rnd() * 0.3), tint[2] * ao * (0.85 + rnd() * 0.3)];
    B.card(p, uAx, vAx, w, h, 0.5, cell, n, c);
  };
  if (kind === 'hedge') {
    const tint: RGB = [0.8, 0.95, 0.62];
    for (const sd of [1, -1]) for (let cx = 0; cx < 3; cx++) for (let ry = 0; ry < 5; ry++) {
      const p = new V3(-0.75 + cx * 0.75 + (rnd() - 0.5) * 0.2, 0.08 + ry * 0.21 + rnd() * 0.05, sd * 0.88);
      put(p, new V3(0, 0, sd), new V3(1, 0, 0), 0.62, 0.62, rnd() < 0.5 ? CELL.small : CELL.light, 0.35, 0.5 + 0.5 * ry / 4, tint);
    }
    for (let k = 0; k < 7; k++) put(new V3(-0.8 + (k % 3) * 0.8 + (rnd() - 0.5) * 0.3, 0.97, (Math.floor(k / 3) - 1) * 0.5), up, new V3(1, 0, 0), 0.6, 0.6, CELL.small, 0.1, 1.0, tint, 1);
  } else if (kind === 'thuja') {
    const tint: RGB = [0.62, 0.85, 0.62];
    for (let k = 0; k < 6; k++) {
      const y = 0.06 + k * 0.165, r = Math.pow(1 - y, 0.85) * 0.95, nn = Math.max(7 - k, 3);
      for (let j = 0; j < nn; j++) {
        const a = (j + (k % 2) * 0.5 + rnd() * 0.3) / nn * 6.283, out = new V3(Math.cos(a), 0, Math.sin(a));
        put(new V3(out.x * r, y, out.z * r), out, new V3(-out.z, 0, out.x), 0.8 - k * 0.05, 0.95 - k * 0.06, CELL.thuja, 0.25, 0.55 + 0.45 * k / 5, tint);
      }
    }
    for (let j = 0; j < 3; j++) put(new V3(0, 0.9, 0), new V3(Math.cos(j * 2.1), 0, Math.sin(j * 2.1)), new V3(1, 0, 0), 0.5, 0.7, CELL.thuja, 0.1, 1.0, tint, 0.6);
  } else {
    const tint: RGB = [0.92, 1.0, 0.72];
    for (let k = 0; k < 30; k++) {
      const th = rnd() * 6.283, cy = rnd() * 0.95, sr = Math.sqrt(1 - cy * cy), rr = 0.6 + 0.4 * rnd();
      const out = new V3(Math.cos(th) * sr, cy, Math.sin(th) * sr).normalize();
      put(new V3(out.x * rr, 0.08 + cy * rr * 0.9, out.z * rr), out, new V3(-out.z, 0, out.x), 0.6, 0.6, rnd() < 0.5 ? CELL.broad : CELL.small, 0.5, 0.45 + 0.55 * cy, tint, 0.5);
    }
  }
  return B.geometry();
}
