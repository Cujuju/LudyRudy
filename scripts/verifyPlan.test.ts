import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import checks, { embeddedFiles, runtimePaths, selection } from './verifyPlan.mts';

// A fixture keeps these tests independent of files that import tracing would not link to them.
const FILES: Record<string, string> = {
  'package.json': '{}',
  'pnpm-lock.yaml': '',
  'vitest.config.ts': '',
  'tsconfig.node.json': '{}',
  'verify.config.mjs': '',
  'new-tool.toml': '',
  'src/shared/remoteName.ts': '',
  'src/shared/themes.ts': '',
  'src/main/window.ts': "join(import.meta.dirname, '../renderer', page)",
  'src/main/paths.test.ts': '',
  'src/renderer/src/Root.tsx': '',
  'src/renderer/src/assets/box.svg': '',
  'src/renderer/src/assets/drive.svg': '',
  'resources/update-public-key.pem': '',
  'resources/icon.ico': '',
  'site/src/App.tsx': '',
  'scripts/dev-launch.ps1': '',
  'scripts/devLaunch.test.ts': "const launcher = join(import.meta.dirname, 'dev-launch.ps1');",
  'scripts/fetch-rclone.mjs': '',
  'scripts/loaded.mjs': '',
  'scripts/release.test.ts': "new URL('./fetch-rclone.mjs', import.meta.url); createRequire(import.meta.url)('./loaded.mjs');",
  'scripts/releasePlan.mts': '',
  'scripts/contract/rc-contract.test.ts': '',
  'scripts/demo/launch.mts': "const ROOT = resolve(import.meta.dirname, '../..');",
  'crates/cli/src/main.rs': '',
  'crates/core/src/rc.rs': 'const KEY: &str = include_str!("../../../resources/update-public-key.pem");',
  'crates/core/tests/recovery.rs': '',
  'crates/desktop-gpui/build.rs': 'println!("cargo:rerun-if-changed=../../resources/icon.ico"); let icon = "../../resources/icon.ico";',
  'crates/desktop-gpui/src/logs.rs': '',
  'crates/desktop-gpui/src/frame/tests.rs': '',
  'crates/desktop-gpui/src/assets.rs': `
    "box.svg" => include_bytes!("../../../src/renderer/src/assets/box.svg"),
    "drive.svg" => include_bytes!(
        "../../../src/renderer/src/assets/drive.svg"
    ),
    include_str!("../../../src/shared/themes.ts")`,
};
const EVERY_STEP = ['lint', 'typecheck', 'test', 'rust format', 'clippy', 'rust tests and smoke', 'smoke electron'];
// Every plan spawns git, which is slow on a loaded machine.
const GIT_TEST_TIMEOUT_MS = 30_000;

let root: string;
beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'ludyrudy-verify-'));
  for (const [file, source] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }
  execFileSync('git', ['init', '-q', '--template=', root]);
}, GIT_TEST_TIMEOUT_MS);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const select = (...changed: string[]) => selection({ root, changed, full: false });
const names = (changed: readonly string[], full = false) => checks({ root, changed: [...changed], full }).steps.map(({ name }) => name);

describe('verification plan', { timeout: GIT_TEST_TIMEOUT_MS }, () => {
  it('runs only related tests for a traced module', () => {
    expect(select('src/shared/remoteName.ts')).toMatchObject({ fullJs: null, related: ['src/shared/remoteName.ts'], crates: [] });
    expect(names(['src/shared/remoteName.ts'])).toEqual(['lint', 'typecheck', 'affected tests', 'smoke electron']);
  });

  it('fails when a changed test file has no tests left', () => {
    const command = (file: string) => checks({ root, changed: [file], full: false }).steps.find(({ name }) => name === 'affected tests')?.command;
    expect(command('src/main/paths.test.ts')).toContain('--passWithNoTests=false');
    // These have no matching test in the default suite, which is not a failure.
    expect(command('src/shared/remoteName.ts')).not.toContain('--passWithNoTests=false');
    expect(command('scripts/contract/rc-contract.test.ts')).not.toContain('--passWithNoTests=false');
  });

  it('starts no app for tests or release tooling', () => {
    expect(names(['src/main/paths.test.ts', 'scripts/releasePlan.mts'])).toEqual(['lint', 'typecheck', 'affected tests']);
    expect(select('crates/desktop-gpui/src/frame/tests.rs', 'crates/core/tests/recovery.rs').smokeNative).toBe(false);
  });

  it.each([
    ['a lockfile', 'pnpm-lock.yaml'],
    ['a manifest', 'package.json'],
    ['tool config', 'vitest.config.ts'],
    ['a compiler config', 'tsconfig.node.json'],
    ['a deleted module', 'src/main/deleted.ts'],
    ['a data file', 'src/renderer/src/assets/box.svg'],
    ['a script run by path', 'scripts/dev-launch.ps1'],
    ['a module read by path', 'scripts/fetch-rclone.mjs'],
    ['a module loaded with createRequire', 'scripts/loaded.mjs'],
  ])('runs every Vitest file for %s', (_kind, file) => {
    expect(select(file, 'src/shared/remoteName.ts').fullJs).toContain(file);
    expect(names([file])).toContain('test');
  });

  it.each([
    ['--full', ['src/shared/remoteName.ts'], true],
    ['no changes', [], false],
    ['an unknown input', ['new-tool.toml'], false],
    ['a new crate', ['crates/cli/src/main.rs'], false],
    ['the plan entry', ['verify.config.mjs'], false],
  ] as const)('runs everything for %s', (_kind, changed, full) => {
    expect(names(changed, full)).toEqual(EVERY_STEP);
  });

  it('checks the changed crate and the crates that depend on it', () => {
    expect(select('crates/desktop-gpui/src/logs.rs')).toMatchObject({ staticJs: false, fullJs: null, crates: ['ludyrudy-gpui'], smokeNative: true });
    for (const file of ['crates/core/src/rc.rs', 'crates/core/src/deleted.rs', 'Cargo.lock', 'crates/desktop-gpui/Cargo.toml']) {
      expect(select(file).crates).toEqual(['ludyrudy-core', 'ludyrudy-gpui']);
    }
  });

  it('checks crates that embed files from the renderer and resources', () => {
    expect(select('src/shared/themes.ts')).toMatchObject({ crates: ['ludyrudy-gpui'], smokeNative: true });
    expect(select('resources/update-public-key.pem').crates).toEqual(['ludyrudy-core', 'ludyrudy-gpui']);
    const embedded = embeddedFiles(root);
    for (const file of ['resources/icon.ico', 'src/renderer/src/assets/box.svg', 'src/renderer/src/assets/drive.svg']) {
      expect(embedded.get(file)).toBe('ludyrudy-gpui');
    }
  });

  it('ignores paths that the bundled app resolves against its build output', () => {
    expect(runtimePaths(root)).not.toContain('src/renderer');
    expect(select('src/renderer/src/Root.tsx').fullJs).toBeNull();
  });

  it('skips code checks for documentation and tests for the website', () => {
    expect(names(['README.md', '.github/workflows/build.yml'])).toEqual(['whitespace']);
    expect(names(['site/src/App.tsx'])).toEqual(['lint', 'typecheck']);
  });
});
