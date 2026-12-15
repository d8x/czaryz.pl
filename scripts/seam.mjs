// Dev-only: look down at the 2x2 terrain tile seams (x = (minX+maxX)/2, z = (minZ+maxZ)/2) on high.
import { chromium } from 'playwright';
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
await p.goto((process.env.URL || 'http://localhost:5176/') + '?autostart=1&q=high' + (process.env.EXTRA || ''));
await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 300000 });
const m = await (await fetch((process.env.URL || 'http://localhost:5176/') + 'assets/meta.json')).json();
const sx = (m.bounds.minX + m.bounds.maxX) / 2, sz = (m.bounds.minZ + m.bounds.maxZ) / 2;
console.log('seam at x', sx, 'z', sz);
for (const [name, x, z, yaw] of [['a', sx, sz + 0.7, 0], ['b', sx + 0.7, sz, 1.57]]) {
  await p.evaluate(([x, z, yaw]) => window.__g.player.place(x, z, yaw, -1.2), [x, z, yaw]);
  await p.waitForTimeout(7000);
  await p.screenshot({ path: `data/preview/${process.env.PFX || 'final'}_seam_${name}.png`, timeout: 180000 });
}
await b.close();
