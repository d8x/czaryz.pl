// node scripts/crossshots.mjs <high|medium|low> <view,view...>  -> data/preview/<PFX>_<view>_<level>.png   (URL env = dev server, PFX env, default c1)
import { chromium } from 'playwright';
const [level = 'high', only] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5291/';
const pfx = process.env.PFX || 'c1';
const views = {
  spawn: null,
  photo: { x: 50, z: -7, yaw: -1.8, pitch: 0.03 },
  window: { x: 34.4, z: -22.2, yaw: 0.6, pitch: 0.12 },
  top: { x: 68, z: -7, yaw: 0, pitch: -1.5707, y: 38 },   // free camera straight down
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
  if (v) await p.evaluate((v) => {
    const g = window.__g, pl = g.player || null;
    if (v.y) { const c = g.camera; c.position.set(v.x, v.y, v.z); c.rotation.set(v.pitch, v.yaw, 0, 'YXZ'); pl.apply = () => {}; }
    else if (pl) pl.place(v.x, v.z, v.yaw, v.pitch);
  }, v);
  await p.waitForTimeout(Number(process.env.WAIT || 4000));
  const stats = await p.evaluate(() => document.getElementById('stats')?.textContent.replace(/\n/g, ' | '));
  await p.screenshot({ path: `data/preview/${pfx}_${name}_${level}.png`, timeout: 180000 });
  console.log(level, name, '|', stats);
}
console.log('console problems:', errs.length ? errs.join('\n') : 'none');
await b.close();
