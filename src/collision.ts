import type { BuildingInfo } from './assets';

/** 2D circle-vs-segment collision on building footprints with a uniform grid. */
export class Collision {
  private cell = 20;
  private grid = new Map<number, number[]>();
  private segs: number[] = []; // ax, az, bx, bz
  constructor(buildings: BuildingInfo[]) {
    for (const b of buildings) {
      const f = b.footprint;
      for (let i = 0; i < f.length; i++) {
        const a = f[i], c = f[(i + 1) % f.length];
        this.add(a[0], a[1], c[0], c[1]);
      }
    }
  }
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  private add(ax: number, az: number, bx: number, bz: number) {
    const id = this.segs.length / 4;
    this.segs.push(ax, az, bx, bz);
    const pad = 1;
    const x0 = Math.floor((Math.min(ax, bx) - pad) / this.cell), x1 = Math.floor((Math.max(ax, bx) + pad) / this.cell);
    const z0 = Math.floor((Math.min(az, bz) - pad) / this.cell), z1 = Math.floor((Math.max(az, bz) + pad) / this.cell);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = this.key(x, z);
      let l = this.grid.get(k);
      if (!l) this.grid.set(k, (l = []));
      l.push(id);
    }
  }
  /** push (pos) out of walls; returns the corrected position */
  resolve(pos: { x: number; z: number }, radius: number) {
    for (let iter = 0; iter < 3; iter++) {
      const l = this.grid.get(this.key(Math.floor(pos.x / this.cell), Math.floor(pos.z / this.cell)));
      if (!l) return;
      let moved = false;
      for (const id of l) {
        const s = this.segs, o = id * 4;
        const ax = s[o], az = s[o + 1], dx = s[o + 2] - ax, dz = s[o + 3] - az;
        const len2 = dx * dx + dz * dz;
        let t = len2 > 0 ? ((pos.x - ax) * dx + (pos.z - az) * dz) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = ax + dx * t, cz = az + dz * t;
        const ox = pos.x - cx, oz = pos.z - cz;
        const d2 = ox * ox + oz * oz;
        if (d2 < radius * radius) {
          const d = Math.sqrt(d2);
          if (d > 1e-6) { pos.x = cx + (ox / d) * radius; pos.z = cz + (oz / d) * radius; }
          else { const n = Math.hypot(dx, dz) || 1; pos.x += (-dz / n) * radius; pos.z += (dx / n) * radius; }
          moved = true;
        }
      }
      if (!moved) return;
    }
  }
}
