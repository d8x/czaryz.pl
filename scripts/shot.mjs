// Dev-only: headless screenshots. Usage: node scripts/shot.mjs <name> "<query>" [--start]
import { chromium } from 'playwright';
const [name, query = '', flag] = process.argv.slice(2);
const url = process.env.URL || 'http://localhost:5173/';
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('[console.' + m.type() + ']', m.text().slice(0, 1500)); });
p.on('pageerror', (e) => console.log('[pageerror]', e.message));
await p.goto(url + '?' + query);
if (flag === '--start') await p.waitForFunction(() => document.getElementById('startbtn').style.display === 'inline-block', null, { timeout: 120000 });
else await p.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 120000 });
await p.waitForTimeout(Number(process.env.WAIT || 4000));
await p.screenshot({ path: `data/preview/game_${name}.png` });
console.log('saved', name, await p.evaluate(() => document.body.dataset.error || 'ok'));
await b.close();
