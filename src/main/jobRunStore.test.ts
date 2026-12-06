import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openJobRunStore, type PersistedRun } from './jobRunStore';

vi.mock('electron', () => ({ app: {}, safeStorage: {} }));

const entry: PersistedRun = {
  configId: 'config', sessionId: 'daemon', managed: false, stopRequested: true,
  job: {
    id: 'backup', configId: 'config', name: 'Backup', mode: 'copy', source: 'drive:photos', destination: 'vault:backup',
    excludes: ['*.tmp'], dryRunDefault: true, enabled: true,
  },
  run: {
    runId: 'run', jobId: 'backup', rcloneJobId: 16, state: 'running', startedAt: '2026-12-05T00:00:00.000Z',
    finishedAt: null, dryRun: true, error: null,
  },
};

let directory: string;
let file: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ludyrudy-job-runs-'));
  file = join(directory, 'job-runs.json');
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('returns no runs for missing, unreadable, or malformed data', async () => {
  const store = openJobRunStore(file);
  expect(store.load()).toEqual([]);
  expect(openJobRunStore(directory).load()).toEqual([]);

  for (const source of ['{invalid json', '{}', JSON.stringify([entry, { ...entry, run: {} }])]) {
    await writeFile(file, source);
    expect(store.load()).toEqual([]);
  }
});

it('round-trips active runs through the profile file', () => {
  openJobRunStore(file).save([entry]);
  expect(openJobRunStore(file).load()).toEqual([entry]);
});
