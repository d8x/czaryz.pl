// Dev-only: material screenshots. Usage: node scripts/matshots.mjs <high|medium|low> [view,view,...]  (URL env; WAIT env ms)
// Saves data/preview/mat_<view>_<level>.png, prints console problems, texture requests and the F3 stats.
import { chromium } from 'playwright';
const [level = 'high', only] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5177/';
const views = {
  spawn: null,
  houses: { x: -30, z: 10, yaw: 1.2, pitch: 0 },
  forest: { x: -640, z: 220, yaw: 1.57, pitch: 0 },
  // crossroads at (67,-7): from (40,10) towards the SE building (remiza at ~ (80,18)); yaw 0 = north (-z), forward = (-sin, -cos)
  xroads_se: { x: 40, z: 10, yaw: -1.9, pitch: 0.0 },
  xroads_ne: { x: 80, z: -30, yaw: 2.6, pitch: -0.02 },
  remiza: { x: 70, z: -12, yaw: -2.6, pitch: 0.0 },
  remiza_close: { x: 78, z: -2, yaw: 3.14, pitch: 0.05 },
};
const want = only ? only.split(',') : Object.keys(views);
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [], reqs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.type() + ': ' + m.text().slice(0, 900)); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
p.on('request', (r) => { if (/textures\//.test(r.url())) reqs.push(r.url().split('/textures/')[1]); });
await p.goto(url + `?autostart=1&stats=1&q=${level}`);
await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 400000 });
for (const name of want) {
  const v = views[name];
  if (v) await p.evaluate((v) => window.__g.player.place(v.x, v.z, v.yaw, v.pitch), v);
  await p.waitForTimeout(Number(process.env.WAIT || 6000));
  const stats = await p.evaluate(() => document.getElementById('stats')?.textContent.replace(/\n/g, ' | '));
  await p.screenshot({ path: `data/preview/mat_${name}_${level}.png`, timeout: 180000 });
  console.log(level, name, '|', stats);
}
console.log('texture requests:', JSON.stringify(reqs));
console.log('console problems:', errs.length ? errs.join('\n') : 'none');
console.log('error:', await p.evaluate(() => document.body.dataset.error || 'none'));
await b.close();
