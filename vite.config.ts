import { defineConfig, type Plugin } from 'vite';
import { rmSync } from 'node:fs';
import path from 'node:path';

// Dev-only mock assets live in public/assets-mock; never ship them.
function dropMockAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'drop-mock-assets',
    apply: 'build',
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir); },
    closeBundle() { rmSync(path.join(outDir, 'assets-mock'), { recursive: true, force: true }); },
  };
}

export default defineConfig({
  base: './',
  plugins: [dropMockAssets()],
  build: { chunkSizeWarningLimit: 1500, assetsDir: 'bundle' },
});
