import { resolve } from 'node:path';
import { defaultServerConditions } from 'vite';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

const serverConditions = ['cujuju-source', ...defaultServerConditions];

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
  environments: { ssr: { resolve: { conditions: serverConditions } } },
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'node', include: ['src/{main,preload,shared}/**/*.test.ts', 'scripts/**/*.test.ts', 'appVersion.test.ts'] },
      },
      {
        extends: true,
        environments: { ssr: { resolve: { conditions: ['browser', ...serverConditions], noExternal: ['solid-js'] } } },
        test: { name: 'renderer', include: ['src/renderer/**/*.test.ts'] },
      },
      {
        extends: true,
        plugins: [solid({ ssr: true })],
        test: { name: 'renderer-ssr', include: ['src/renderer/**/*.test.tsx'] },
      },
    ],
  },
});
