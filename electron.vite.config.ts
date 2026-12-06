import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import license from 'rollup-plugin-license';
import solid from 'vite-plugin-solid';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { appVersion, gitBuild } from './appVersion.ts';

const root = import.meta.dirname;
/** Created by `pnpm release keygen`; without it the build cannot verify, so it never updates. */
const UPDATE_PUBLIC_KEY_FILE = resolve(root, 'resources/update-public-key.pem');
const updatePublicKey = existsSync(UPDATE_PUBLIC_KEY_FILE) ? readFileSync(UPDATE_PUBLIC_KEY_FILE, 'utf8').trim() : '';
const shared = { '@shared': resolve(root, 'src/shared') };
const build = { __APP_VERSION__: JSON.stringify(appVersion(root)), __APP_BUILD__: JSON.stringify(gitBuild(root)) };
const bundledLicenses = (bundle: string) => license({
  thirdParty: {
    allow: { test: '(MIT OR ISC OR 0BSD OR BSD-2-Clause OR BSD-3-Clause OR Apache-2.0)', failOnUnlicensed: true, failOnViolation: true },
    output: { file: resolve(root, `out/licenses/npm-${bundle}.txt`) },
  },
});

export default defineConfig(({ command }) => {
  const devBuild = command === 'serve';
  const define = { ...build, __DEV_BUILD__: JSON.stringify(devBuild) };
  // No key, no updates: the production feed would install production, not update the dev build.
  const mainDefine = { ...define, __UPDATE_PUBLIC_KEY__: JSON.stringify(devBuild ? '' : updatePublicKey) };
  const sourceCondition = 'cujuju-source';
  const nativeResolve = (conditions: readonly string[]) => ({
    resolve: { alias: shared },
    environments: { ssr: { resolve: { conditions: [sourceCondition, ...conditions] } } },
  });
  const externalizeDeps = { exclude: ['@cujuju/electron-updates', '@cujuju/electron-notices'] };
  return {
    main: { ...nativeResolve(defaultServerConditions), plugins: [bundledLicenses('main')], define: mainDefine, build: { externalizeDeps } },
    preload: {
      ...nativeResolve(defaultClientConditions), plugins: [bundledLicenses('preload')], define,
      build: { externalizeDeps, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
    },
    renderer: {
      plugins: [solid(), bundledLicenses('renderer')], define,
      resolve: {
        alias: { ...shared, '@': resolve(root, 'src/renderer/src') },
        conditions: [sourceCondition, ...defaultClientConditions], dedupe: ['solid-js'],
      },
      server: { host: '127.0.0.1', fs: { allow: [root, resolve(root, '../solidjs-toolkit')] } },
      build: { rollupOptions: { input: {
        index: resolve(root, 'src/renderer/index.html'), notice: resolve(root, 'src/renderer/notice.html'),
      } } },
    },
  };
});
