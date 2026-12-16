// node scripts/hdrishots.mjs <prefix l0|l1> <high|medium|low> [views]  -> data/preview/<prefix>_<view>_<level>.png
import { chromium } from 'playwright';
const [prefix, level = 'high', only] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5191/';
const views = { spawn: null, west: { x: 40, z: -15, yaw: 1.3, pitch: 0 }, sun: { x: 40, z: -15, yaw: -1.97, pitch: 0.25 } };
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
  await p.waitForTimeout(Number(process.env.WAIT || 5000));
  const stats = await p.evaluate(() => document.getElementById('stats')?.textContent.replace(/\n/g, ' | '));
  await p.screenshot({ path: `data/preview/${prefix}_${name}_${level}.png`, timeout: 180000 });
  console.log(level, name, '|', stats);
}
console.log('console problems:', errs.length ? errs.join('\n') : 'none');
await b.close();
