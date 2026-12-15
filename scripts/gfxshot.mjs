// Dev-only: headless screenshot + FPS. Usage: node scripts/gfxshot.mjs <name> "<query>"   (URL env, WAIT env ms)
import { chromium } from 'playwright';
const [name, query = ''] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5176/';
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('[console.' + m.type() + ']', m.text().slice(0, 1800)); });
p.on('pageerror', (e) => console.log('[pageerror]', e.message));
await p.goto(url + '?autostart=1&stats=1&' + query);
await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 300000 });
await p.waitForTimeout(Number(process.env.WAIT || 6000));
const stats = await p.evaluate(() => document.getElementById('stats')?.textContent);
console.log('stats', JSON.stringify(stats));
await p.screenshot({ path: `data/preview/gfx_${name}.png`, timeout: 180000 });
console.log('saved', name, '|', (stats || '').replace(/\n/g, ' | '), '|', await p.evaluate(() => document.body.dataset.error || 'ok'));
await b.close();
