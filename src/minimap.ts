import type { Assets } from './assets';

/** Minimap: heading-up, orthophoto + footprints + roads. Big map (M): north-up, whole area. */
export class Minimap {
  private mini = document.getElementById('mini') as HTMLCanvasElement;
  private big = document.getElementById('bigmap') as HTMLCanvasElement;
  private addr = document.getElementById('addr')!;
  private place = document.getElementById('place')!;
  private hud = document.getElementById('hud')!;
  bigOpen = false;
  private acc = 0;
  constructor(private a: Assets) {
    this.bigClose.addEventListener('click', () => this.toggleBig(false));
    this.big.addEventListener('click', () => { if (document.body.classList.contains('mobile')) this.toggleBig(false); });
  }
  show(v: boolean) { this.hud.style.display = v ? 'block' : 'none'; }
  private bigClose = document.getElementById('bigclose')!;
  toggleBig(v = !this.bigOpen) {
    this.bigOpen = v;
    document.body.classList.toggle('bigmap', v);   // CSS hides the touch buttons so they don't overlap the close button
    this.big.style.display = v ? 'block' : 'none';
    this.bigClose.style.display = v && document.body.classList.contains('mobile') ? 'block' : 'none';
  }

  private draw(cv: HTMLCanvasElement, px: number, pz: number, yaw: number, northUp: boolean, metersAcross: number) {
    const ctx = cv.getContext('2d')!;
    const W = cv.width, t = this.a.meta.terrain, b = this.a.meta.bounds;
    const s = W / metersAcross;
    ctx.save();
    ctx.fillStyle = '#26311f';
    ctx.fillRect(0, 0, W, W);
    ctx.translate(W / 2, W / 2);
    if (!northUp) ctx.rotate(yaw);
    ctx.scale(s, s);
    if (northUp) ctx.translate(-(b.minX + b.maxX) / 2, -(b.minZ + b.maxZ) / 2);
    else ctx.translate(-px, -pz);
    const Wm = (t.cols - 1) * t.cell, Hm = (t.rows - 1) * t.cell;
    ctx.drawImage(this.a.ortho, t.x0, t.z0, Wm, Hm);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const r of this.a.roads) {
      ctx.strokeStyle = r.type === 'track' ? 'rgba(200,170,110,0.85)' : 'rgba(235,235,225,0.85)';
      ctx.lineWidth = Math.max(r.width, 2.5 / s);
      ctx.beginPath();
      r.pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[2]) : ctx.moveTo(p[0], p[2])));
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(200,60,40,0.85)'; ctx.strokeStyle = '#3a0d08'; ctx.lineWidth = 0.6 / s;
    for (const bd of this.a.buildings) {
      ctx.beginPath();
      bd.footprint.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    if (northUp) { // player marker in world space
      ctx.translate(px, pz); ctx.rotate(-yaw); ctx.scale(1 / s, 1 / s);
    } else { ctx.setTransform(1, 0, 0, 1, W / 2, W / 2); }
    ctx.fillStyle = '#ffd400'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    const k = northUp ? 1.6 : 1;
    ctx.beginPath(); ctx.moveTo(0, -14 * k); ctx.lineTo(9 * k, 10 * k); ctx.lineTo(0, 5 * k); ctx.lineTo(-9 * k, 10 * k); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
    // north indicator
    ctx.save();
    ctx.fillStyle = '#fff'; ctx.font = `bold ${W / 16}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
    if (northUp) ctx.fillText('N', W / 2, W / 24);
    else {
      const r = W / 2 - W / 20;
      ctx.fillText('N', W / 2 + Math.sin(yaw) * r, W / 2 - Math.cos(yaw) * r);
    }
    ctx.restore();
  }

  update(dt: number, px: number, pz: number, yaw: number) {
    this.acc += dt;
    if (this.acc < 1 / 15) return;
    this.acc = 0;
    this.draw(this.mini, px, pz, yaw, false, 280);
    if (this.bigOpen) {
      const b = this.a.meta.bounds;
      this.draw(this.big, px, pz, yaw, true, Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 1.02);
    }
    let best: { label: string; d: number } | null = null;
    for (const ad of this.a.places.addresses) {
      const d = Math.hypot(ad.x - px, ad.z - pz);
      if (!best || d < best.d) best = { label: ad.label, d };
    }
    this.addr.textContent = best ? best.label : '';
    let pl: { name: string; d: number } | null = null;
    for (const p of this.a.places.places) {
      const d = Math.hypot(p.x - px, p.z - pz);
      if (d < 300 && (!pl || d < pl.d)) pl = { name: p.name, d };
    }
    this.place.textContent = pl ? pl.name : '';
  }
}
