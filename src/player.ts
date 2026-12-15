import * as THREE from 'three';
import type { Heightmap } from './terrain';
import type { Collision } from './collision';

export const EYE = 1.7, RADIUS = 0.3;

export class Player {
  pos = new THREE.Vector3();
  yaw = 0; // 0 = looking north (-z); positive = turn left
  pitch = 0;
  fast = false;
  private keys = new Set<string>();
  private eyeY = 0;
  constructor(private cam: THREE.PerspectiveCamera, private hm: Heightmap, private col: Collision,
    private bounds: { minX: number; maxX: number; minZ: number; maxZ: number }) {
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyF') this.fast = !this.fast;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }
  place(x: number, z: number, yaw: number, pitch = 0) {
    this.pos.set(x, this.hm.at(x, z), z);
    this.yaw = yaw; this.pitch = pitch;
    this.eyeY = this.pos.y + EYE;
    this.col.resolve(this.pos, RADIUS);
    this.apply();
  }
  look(dx: number, dy: number) {
    this.yaw -= dx * 0.0022;
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - dy * 0.0022));
  }
  get speed() {
    if (this.fast) return 15;
    return this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 4 : 1.4;
  }
  update(dt: number, active: boolean) {
    if (active) {
      const k = this.keys;
      const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
      const s = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
      if (f || s) {
        const l = Math.hypot(f, s), sp = this.speed * dt / l;
        const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
        // forward = (-sin, -cos), right = (cos, -sin)
        const mx = (-sin * f + cos * s) * sp, mz = (-cos * f - sin * s) * sp;
        const steps = Math.max(1, Math.ceil(Math.hypot(mx, mz) / 0.2));
        for (let i = 0; i < steps; i++) {
          this.pos.x += mx / steps; this.pos.z += mz / steps;
          this.col.resolve(this.pos, RADIUS);
        }
        const b = this.bounds, m = 6;
        this.pos.x = Math.min(Math.max(this.pos.x, b.minX + m), b.maxX - m);
        this.pos.z = Math.min(Math.max(this.pos.z, b.minZ + m), b.maxZ - m);
      }
    }
    this.pos.y = this.hm.at(this.pos.x, this.pos.z);
    const target = this.pos.y + EYE;
    this.eyeY += (target - this.eyeY) * Math.min(1, dt * 14);
    this.apply();
  }
  private apply() {
    this.cam.position.set(this.pos.x, this.eyeY, this.pos.z);
    this.cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }
}
