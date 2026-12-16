import type { Road } from './assets';

export type V2 = [number, number];
/** One boundary vertex of a junction patch: world x/z and the edge-fade value (1 on the outline, 0 on the arm axis). */
export interface JVert { x: number; z: number; c: number }
export interface Junction { cx: number; cz: number; verts: JVert[] }

const DIRT = new Set(['track', 'path', 'footway', 'service']);
export const isAsphalt = (r: Road) => r.surface === 'asphalt' || (r.surface !== 'gravel' && r.surface !== 'dirt' && !DIRT.has(r.type));
/** Drawn asphalt width: the survey 4.5-5 m plus the worn edge that the orthophoto shows (5-5.5 m). */
export const roadWidth = (r: Road) => (isAsphalt(r) ? r.width + 0.4 : r.width);

// Fillet reach (m, along each edge from the corner point) by the angle gap; sized from the orthophoto outline of the crossroads
// (large flared corners towards the cemetery and the remiza, tight one at the NE/E corner).
const reach = (gapDeg: number) => (gapDeg > 100 ? 6.5 : 4.2);

const at = (pts: Road['pts'], d: number): { p: V2; t: V2; seg: number } => {
  let acc = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
    if (acc + l >= d || i + 2 === pts.length) {
      const f = l > 0 ? Math.min((d - acc) / l, 1) : 0;
      return { p: [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][2] + (pts[i + 1][2] - pts[i][2]) * f], t: [(pts[i + 1][0] - pts[i][0]) / l, (pts[i + 1][2] - pts[i][2]) / l], seg: i };
    }
    acc += l;
  }
  return { p: [pts[0][0], pts[0][2]], t: [1, 0], seg: 0 };
};

interface Arm { road: Road; atStart: boolean; d: V2; hw: number; L: number; ang: number }

/**
 * Finds the points where three or more asphalt roads end together, trims every arm back to the edge of a flared junction patch
 * and returns that patch's outline (arm mouths + quadratic fillets tangent to the arm edges), so the crossroads is one continuous
 * surface. The fan from the centre to `verts` shares the exact mouth vertices with the trimmed arm strips (no seam, no overlap).
 */
export function buildJunctions(roads: Road[]): { roads: Road[]; junctions: Junction[] } {
  const nodes = new Map<string, Arm[]>();
  const key = (x: number, z: number) => Math.round(x * 2) + ',' + Math.round(z * 2);
  for (const r of roads) {
    if (!isAsphalt(r) || r.pts.length < 3) continue;
    for (const atStart of [true, false]) {
      const p = atStart ? r.pts[0] : r.pts[r.pts.length - 1];
      const k = key(p[0], p[2]);
      if (!nodes.has(k)) nodes.set(k, []);
      nodes.get(k)!.push({ road: r, atStart, d: [0, 0], hw: roadWidth(r) / 2, L: 0, ang: 0 });
    }
  }
  const trim = new Map<Road, { start?: number; end?: number }>();
  const junctions: Junction[] = [];
  for (const arms of nodes.values()) {
    if (arms.length < 3) continue;
    const r0 = arms[0].road, p0 = arms[0].atStart ? r0.pts[0] : r0.pts[r0.pts.length - 1];
    const C: V2 = [p0[0], p0[2]];
    for (const a of arms) {
      const pts = a.atStart ? a.road.pts : [...a.road.pts].reverse();
      const q = at(pts, 7).p;
      const l = Math.hypot(q[0] - C[0], q[1] - C[1]);
      a.d = [(q[0] - C[0]) / l, (q[1] - C[1]) / l];
      a.ang = Math.atan2(a.d[1], a.d[0]);
    }
    arms.sort((a, b) => a.ang - b.ang);
    const n = arms.length;
    const corners: { i: number; j: number; K: V2; ti: V2; tj: V2 }[] = [];
    for (let i = 0; i < n; i++) {
      const A = arms[i], B = arms[(i + 1) % n];
      let gap = B.ang - A.ang; if (gap <= 0) gap += Math.PI * 2;
      if (gap > Math.PI * 0.95) continue;                              // wide gap: no corner to round
      const nA: V2 = [-A.d[1], A.d[0]], nB: V2 = [-B.d[1], B.d[0]];
      // C + nA*hwA + dA*s = C - nB*hwB + dB*u
      const rx = -nB[0] * B.hw - nA[0] * A.hw, rz = -nB[1] * B.hw - nA[1] * A.hw;
      const det = A.d[0] * -B.d[1] - -B.d[0] * A.d[1];
      const s = (rx * -B.d[1] - -B.d[0] * rz) / det, u = (A.d[0] * rz - A.d[1] * rx) / det;
      const K: V2 = [C[0] + nA[0] * A.hw + A.d[0] * s, C[1] + nA[1] * A.hw + A.d[1] * s];
      const t = reach(gap * 180 / Math.PI);
      A.L = Math.max(A.L, s + t + 0.3); B.L = Math.max(B.L, u + t + 0.3);
      corners.push({ i, j: (i + 1) % n, K, ti: [K[0] + A.d[0] * t, K[1] + A.d[1] * t], tj: [K[0] + B.d[0] * t, K[1] + B.d[1] * t] });
    }
    for (const a of arms) {
      if (a.L < 1.5) a.L = 1.5;
      const pts = a.atStart ? a.road.pts : [...a.road.pts].reverse();
      const info = at(pts, a.L);
      (a as Arm & { cut?: V2; tan?: V2 }).cut = info.p; (a as Arm & { cut?: V2; tan?: V2 }).tan = info.t;
      const e = trim.get(a.road) ?? {}; if (a.atStart) e.start = a.L; else e.end = a.L; trim.set(a.road, e);
    }
    const verts: JVert[] = [];
    const cornerAfter = new Map(corners.map((c) => [c.i, c]));
    for (let i = 0; i < n; i++) {
      const a = arms[i] as Arm & { cut: V2; tan: V2 };
      const nn: V2 = [-a.tan[1], a.tan[0]];
      // outward tangent from the cut point; the arm's own direction as seen from the centre decides the side
      const sg = nn[0] * a.d[0] + nn[1] * a.d[1] >= 0 ? 1 : -1;
      const nl: V2 = [nn[0] * sg, nn[1] * sg];
      verts.push({ x: a.cut[0] - nl[0] * a.hw, z: a.cut[1] - nl[1] * a.hw, c: 1 });
      verts.push({ x: a.cut[0], z: a.cut[1], c: 0 });
      verts.push({ x: a.cut[0] + nl[0] * a.hw, z: a.cut[1] + nl[1] * a.hw, c: 1 });
      const cn = cornerAfter.get(i);
      if (cn) {
        const N = 9;
        for (let k = 0; k <= N; k++) {
          const f = k / N, w0 = (1 - f) * (1 - f), w1 = 2 * f * (1 - f), w2 = f * f;
          verts.push({ x: w0 * cn.ti[0] + w1 * cn.K[0] + w2 * cn.tj[0], z: w0 * cn.ti[1] + w1 * cn.K[1] + w2 * cn.tj[1], c: 1 });
        }
      }
    }
    junctions.push({ cx: C[0], cz: C[1], verts });
  }
  const out = roads.map((r) => {
    const t = trim.get(r);
    if (!t) return r;
    let pts = r.pts;
    const cut = (p: Road['pts'], d: number) => {
      const info = at(p, d), y = p[info.seg][1];
      let acc = 0, i = 0;
      for (; i + 1 < p.length; i++) { acc += Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][2] - p[i][2]); if (acc > d + 1e-6) break; }
      return [[info.p[0], y, info.p[1]] as [number, number, number], ...p.slice(i + 1)];
    };
    if (t.start !== undefined) pts = cut(pts, t.start);
    if (t.end !== undefined) pts = cut([...pts].reverse(), t.end).reverse();
    return { ...r, pts };
  });
  return { roads: out, junctions };
}
