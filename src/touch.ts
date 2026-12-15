import type { Player } from './player';

const LOOK_SENS = 1.5; // multiplier on the mouse sensitivity (px -> rad) for finger drags

/**
 * Touch controls: fixed virtual joystick (#joy) + drag-to-look anywhere else + buttons.
 * Multi-touch: every finger is tracked by its Touch.identifier, so move and look work together.
 */
export class TouchControls {
  private joyId: number | null = null;
  private lookId: number | null = null;
  private lookX = 0;
  private lookY = 0;
  private joy = document.getElementById('joy')!;
  private knob = document.getElementById('joyk')!;
  private root = document.getElementById('touch')!;
  enabled = false; // true while walking (no overlay open)

  constructor(private player: Player) {
    const opt = { passive: false } as AddEventListenerOptions;
    addEventListener('touchstart', (e) => this.start(e), opt);
    addEventListener('touchmove', (e) => this.move(e), opt);
    addEventListener('touchend', (e) => this.end(e), opt);
    addEventListener('touchcancel', (e) => this.end(e), opt);
    addEventListener('contextmenu', (e) => e.preventDefault());
    // iOS Safari ignores touch-action for pinch; block gesture events explicitly
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) addEventListener(t, (e) => e.preventDefault());
  }

  setEnabled(v: boolean) {
    this.enabled = v;
    this.root.classList.toggle('on', v);
    if (!v) this.release();
  }

  private release() {
    this.joyId = this.lookId = null;
    this.player.setAnalog(0, 0);
    this.knob.style.transform = '';
  }

  private isButton(t: EventTarget | null) { return t instanceof Element && !!t.closest('button'); }

  private start(e: TouchEvent) {
    if (!this.enabled || document.body.classList.contains('bigmap')) return;
    for (const t of Array.from(e.changedTouches)) {
      if (this.isButton(t.target)) continue; // buttons handle their own taps
      if (e.cancelable) e.preventDefault();
      const r = this.joy.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const inJoy = Math.hypot(t.clientX - cx, t.clientY - cy) < r.width * 0.85;
      if (inJoy && this.joyId === null) { this.joyId = t.identifier; this.joyUpdate(t); }
      else if (!inJoy && this.lookId === null) { this.lookId = t.identifier; this.lookX = t.clientX; this.lookY = t.clientY; }
    }
  }

  private move(e: TouchEvent) {
    if (!this.enabled) return;
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.joyId) { if (e.cancelable) e.preventDefault(); this.joyUpdate(t); }
      else if (t.identifier === this.lookId) {
        if (e.cancelable) e.preventDefault();
        this.player.look((t.clientX - this.lookX) * LOOK_SENS, (t.clientY - this.lookY) * LOOK_SENS);
        this.lookX = t.clientX; this.lookY = t.clientY;
      }
    }
  }

  private end(e: TouchEvent) {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.joyId) { this.joyId = null; this.player.setAnalog(0, 0); this.knob.style.transform = ''; }
      if (t.identifier === this.lookId) this.lookId = null;
    }
  }

  private joyUpdate(t: Touch) {
    const r = this.joy.getBoundingClientRect();
    const R = r.width / 2;
    let dx = t.clientX - (r.left + R), dy = t.clientY - (r.top + R);
    const d = Math.hypot(dx, dy);
    if (d > R) { dx *= R / d; dy *= R / d; }
    this.knob.style.transform = `translate(${dx}px,${dy}px)`;
    const dead = 0.12;
    const raw = Math.min(1, d / R);
    const m = raw < dead ? 0 : (raw - dead) / (1 - dead);
    const len = Math.hypot(dx, dy) || 1;
    this.player.setAnalog((dx / len) * m, (-dy / len) * m); // x: right, y: forward
  }
}
