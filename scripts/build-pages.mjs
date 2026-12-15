// Builds dist/ for GitHub Pages (custom domain czaryz.pl) and password-gates index.html.
// Usage: CZARYZ_PASSWORD=... npm run build:pages
// Casual gate only: only dist/index.html is encrypted (StaticCrypt); assets stay public.
import { execFileSync } from 'node:child_process';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const password = process.env.CZARYZ_PASSWORD;
if (!password) {
  console.error('ERROR: environment variable CZARYZ_PASSWORD is not set.\n' +
    'Usage: CZARYZ_PASSWORD=<haslo> npm run build:pages');
  process.exit(1);
}
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

run(npm, ['run', 'build']);

const tmp = path.join(root, 'node_modules', '.cache', 'staticrypt-out');
rmSync(tmp, { recursive: true, force: true });
// Password goes via env (STATICRYPT_PASSWORD), never on the command line; --config false avoids writing a salt file.
run(npx, ['staticrypt', path.join(dist, 'index.html'), '--config', 'false', '--directory', tmp,
  '--remember', '30', '--short',
  '--template-title', 'Spacer po Czaryżu',
  '--template-instructions', 'Podaj hasło, aby wejść.',
  '--template-placeholder', 'Hasło',
  '--template-button', 'Wejdź',
  '--template-error', 'Złe hasło',
  '--template-remember', 'Zapamiętaj mnie',
  '--template-toggle-show', 'Pokaż hasło',
  '--template-toggle-hide', 'Ukryj hasło',
], { env: { ...process.env, STATICRYPT_PASSWORD: password } });

const enc = path.join(tmp, 'index.html');
if (!existsSync(enc)) { console.error('ERROR: StaticCrypt produced no index.html'); process.exit(1); }
renameSync(enc, path.join(dist, 'index.html'));
rmSync(tmp, { recursive: true, force: true });

writeFileSync(path.join(dist, 'CNAME'), 'czaryz.pl\n');
writeFileSync(path.join(dist, '.nojekyll'), '');
console.log('\nbuild:pages OK -> dist/ (encrypted index.html, CNAME, .nojekyll)');
