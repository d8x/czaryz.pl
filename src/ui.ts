import { STORAGE_KEY, type Quality, type QualityLevel } from './quality';

const LABELS: [QualityLevel, string][] = [['low', 'Niska'], ['medium', 'Średnia'], ['high', 'Wysoka']];

/** Fills every [data-qsel] container with the Niska/Średnia/Wysoka switch. Choosing stores it and reloads with ?q=. */
export function setupQualityControl(current: QualityLevel) {
  document.querySelectorAll<HTMLElement>('[data-qsel]').forEach((box) => {
    box.append('Jakość grafiki:');
    for (const [lvl, label] of LABELS) {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = lvl === current ? 'on' : '';
      b.onclick = (ev) => {
        ev.stopPropagation();
        if (lvl === current) return;
        try { localStorage.setItem(STORAGE_KEY, lvl); } catch { /* private mode */ }
        const u = new URL(location.href);
        u.searchParams.set('q', lvl);
        location.href = u.toString();
      };
      box.append(b);
    }
  });
}

/** Mobile layout flag (CSS keys off body.mobile). */
export function applyBodyClasses(q: Quality) {
  document.body.classList.toggle('mobile', q.mobile);
}

let hintTimer = 0;
export function showHint(text: string, ms = 9000) {
  const el = document.getElementById('hint')!;
  el.textContent = text;
  el.style.display = 'block';
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => { el.style.display = 'none'; }, ms);
}

/**
 * Average FPS over [1 s, 6 s] after start (first second skipped: shader compile hitches).
 * Call tick(dt) each frame once the walk has started. Only hints; never switches quality by itself.
 */
export class FpsWatch {
  private t0 = 0; private last = 0; private frames = 0; private done: boolean;
  constructor(q: Quality) { this.done = q.level === 'low'; }
  /** Wall-clock based, so slow frames (dt is clamped in the main loop) count as slow. */
  tick() {
    if (this.done) return;
    const now = performance.now();
    if (!this.t0) { this.t0 = now; return; }
    const t = (now - this.t0) / 1000;
    if (t < 1) return;
    if (!this.last) { this.last = now; return; }
    this.frames++;
    const span = (now - this.last) / 1000;
    if (span >= 5) {
      this.done = true;
      const fps = this.frames / span;
      if (fps < 24) showHint(`Mała płynność (${fps.toFixed(0)} FPS). Wybierz niższą jakość grafiki w menu pauzy.`);
    }
  }
}

/** Portrait hint on touch devices: shown for a few seconds, play is never blocked. */
export function setupRotateHint() {
  const el = document.getElementById('rotate')!;
  const mq = matchMedia('(orientation: portrait)');
  let timer = 0;
  const upd = () => {
    clearTimeout(timer);
    if (mq.matches && document.body.dataset.walking === '1') {
      el.style.display = 'block';
      timer = window.setTimeout(() => { el.style.display = 'none'; }, 6000);
    } else el.style.display = 'none';
  };
  mq.addEventListener?.('change', upd);
  return upd; // call when the walk starts
}

/** Best effort fullscreen + landscape lock (Android Chrome). iPhone Safari has neither; errors are ignored. */
export function tryFullscreen() {
  try {
    const de = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
    const p = de.requestFullscreen ? de.requestFullscreen({ navigationUI: 'hide' }) : de.webkitRequestFullscreen?.();
    Promise.resolve(p).then(() => {
      const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      return o?.lock?.('landscape');
    }).catch(() => {});
  } catch { /* unsupported */ }
}

export function setupContextLoss(canvas: HTMLCanvasElement) {
  const msg = document.getElementById('ctxmsg')!;
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); msg.style.display = 'flex'; });
  canvas.addEventListener('webglcontextrestored', () => location.reload());
}
