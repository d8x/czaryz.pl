// Dev-only smoke test: per quality level, load once, visit the 4 standard views, log console errors, draw calls, FPS, network.
// Usage: node scripts/smoke.mjs <high|medium|low> [prefix]   (URL env; saves data/preview/<prefix>_<view>_<level>.png)
import { chromium } from 'playwright';
const [level = 'high', prefix = 'smoke'] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5176/';
const views = {
  spawn: null,
  houses: { x: -30, z: 10, yaw: 1.2, pitch: 0 },
  forest: { x: -640, z: 220, yaw: 1.57, pitch: 0 },
  construction: { x: -145.5, z: -85.8, yaw: -1.57, pitch: 0 },
};
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [], reqs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.type() + ': ' + m.text().slice(0, 600)); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
p.on('request', (r) => { if (/\.(jpg|png|glb|bin|f32|json)(\?|$)/.test(r.url())) reqs.push(r.url().split('/').pop()); });
await p.goto(url + `?autostart=1&stats=1&q=${level}`);
await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 300000 });
for (const [name, v] of Object.entries(views)) {
  if (v) await p.evaluate((v) => window.__g.player.place(v.x, v.z, v.yaw, v.pitch), v);
  await p.waitForTimeout(Number(process.env.WAIT || 7000));
  const stats = await p.evaluate(() => document.getElementById('stats')?.textContent.replace(/\n/g, ' | '));
  await p.screenshot({ path: `data/preview/${prefix}_${name}_${level}.png`, timeout: 180000 });
  console.log(level, name, '|', stats);
}
console.log('network:', JSON.stringify(reqs.reduce((a, f) => ((a[f] = (a[f] || 0) + 1), a), {})));
console.log('console problems:', errs.length ? errs.join('\n') : 'none');
await b.close();
