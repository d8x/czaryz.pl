// node scripts/vegshots.mjs <high|medium|low> [views]  -> data/preview/${process.env.PFX || 't2'}_<view>_<level>.png   (URL env = dev server)
import { chromium } from 'playwright';
const [level = 'high', only] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5191/';
const views = {
  spawn: null,
  west: { x: 40, z: -15, yaw: 1.3, pitch: 0 },
  tree_close: { x: 80, z: 7, yaw: -1.57, pitch: 0.22, file: 't2_tree_close' },
  conifer: { x: 57, z: 2, yaw: -1.57, pitch: 0.4 },
  pop_a: { x: 98, z: 3, yaw: 0, pitch: 0.12 },
  pop_b: { x: 98, z: 15, yaw: 0, pitch: 0.12 },
  grass_close: { x: 55, z: -12, yaw: 1.3, pitch: -0.42, file: 't2_grass_close' },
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
