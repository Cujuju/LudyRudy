import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appVersion, gitBuild } from './appVersion';

const GIT_TEST_TIMEOUT_MS = 15_000;
let tempDir: string;
let repo: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', encoding: 'utf8' }).trim();

beforeEach(() => {
  const cache = join(import.meta.dirname, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  tempDir = mkdtempSync(join(cache, 'version-test-'));
  const config = join(tempDir, 'gitconfig');
  writeFileSync(config, `[user]
  name = Version Test
  email = version-test@example.test
[commit]
  gpgsign = false
`);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  repo = join(tempDir, 'repo');
  mkdirSync(repo);
  git('init', '--initial-branch=main', '--template=');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tempDir, { recursive: true, force: true });
});

const commit = (message: string) => git('commit', '--allow-empty', '-m', message);

describe('git-derived build identity', () => {
  it('handles an unborn repository', () => {
    expect(appVersion(repo)).toBe('0.0.0');
    expect(gitBuild(repo)).toBe('dev');
  });

  it('counts feature and patch commits', { timeout: GIT_TEST_TIMEOUT_MS }, () => {
    commit('chore: scaffold');
    expect(appVersion(repo)).toBe('0.0.1');
    commit('feat(shell)!: add desktop shell');
    expect(appVersion(repo)).toBe('0.1.0');
    commit('fix: restore window bounds');
    expect(appVersion(repo)).toBe('0.1.1');
    const head = git('rev-parse', '--short', 'HEAD');
    expect(gitBuild(repo)).toBe(head);
    writeFileSync(join(repo, 'local.txt'), 'untracked');
    expect(gitBuild(repo)).toBe(`${head}-dirty`);
  });
});
