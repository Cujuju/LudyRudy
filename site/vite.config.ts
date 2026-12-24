import { resolve } from 'node:path';
import license from 'rollup-plugin-license';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

const site = import.meta.dirname;
const repo = resolve(site, '..');
const outDir = resolve(repo, 'dist/site');

export default defineConfig({
  root: site,
  // Relative URLs let the build run from any host path.
  base: './',
  plugins: [solid(), license({ thirdParty: { output: { file: resolve(outDir, 'licenses.txt') } } })],
  resolve: {
    alias: {
      '@shared': resolve(repo, 'src/shared'),
      '@': resolve(repo, 'src/renderer/src'),
      // The default entry compiles every icon from source; the prebuilt one keeps builds fast.
      'lucide-solid': resolve(repo, 'node_modules/lucide-solid/dist/esm/lucide-solid.mjs'),
    },
  },
  server: { fs: { allow: [repo] } },
  build: { outDir, emptyOutDir: true },
});
