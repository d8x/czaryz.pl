// Dev-only: FPS with / without photo textures at the same view. Usage: node scripts/fpscmp.mjs <low|medium|high> <tex 0|1> [x z yaw]
import { chromium } from 'playwright';
const [level, tex, x = '-30', z = '10', yaw = '1.2'] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
await p.goto((process.env.URL || 'http://localhost:5177/') + `?autostart=1&stats=1&q=${level}&tex=${tex}&x=${x}&z=${z}&yaw=${yaw}`);
await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 400000 });
await p.waitForTimeout(4000);
const n = await p.evaluate(() => new Promise((res) => { let c = 0; const t0 = performance.now(); const f = () => { c++; if (performance.now() - t0 > 12000) res(c / ((performance.now() - t0) / 1000)); else requestAnimationFrame(f); }; requestAnimationFrame(f); }));
console.log(level, 'tex=' + tex, 'rAF fps', n.toFixed(2), '|', await p.evaluate(() => document.getElementById('stats')?.textContent.replace(/\n/g, ' | ')));
await b.close();
