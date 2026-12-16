// node scripts/vegshots.mjs <high|medium|low> [views]  -> data/preview/${process.env.PFX || 't2'}_<view>_<level>.png   (URL env = dev server)
import { chromium } from 'playwright';
const [level = 'high', only] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5191/';
const views = {
  spawn: null,
  remiza: { x: 50, z: -7, yaw: -1.8, pitch: 0.03 },
  remiza2: { x: 78, z: 3, yaw: 3.0, pitch: 0.08 },
  door: { x: 104, z: 23, yaw: 1.57, pitch: 0.0 },
  house118: { x: 100, z: -3, yaw: 0.05, pitch: 0.12 },
  window: { x: 36.2, z: -22.5, yaw: 0.0, pitch: 0.1 },
};
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.type() + ': ' + m.text().slice(0, 400)); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await p.goto(url + `?autostart=1&stats=1&q=${level}`);
await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 400000 });
for (const [name, v] of Object.entries(views)) {
  if (only && !only.split(',').includes(name)) continue;
  if (v) await p.evaluate((v) => window.__g.player.place(v.x, v.z, v.yaw, v.pitch), v);
  await p.waitForTimeout(Number(process.env.WAIT || 4000));
  const stats = await p.evaluate(() => document.getElementById('stats')?.textContent.replace(/\n/g, ' | '));
  await p.screenshot({ path: `data/preview/${v?.file ?? `${process.env.PFX || 't2'}_${name}_${level}`}.png`, timeout: 180000 });
  console.log(level, name, '|', stats);
}
console.log('console problems:', errs.length ? errs.join('\n') : 'none');
await b.close();
