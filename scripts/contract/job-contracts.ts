import { expect, it, vi } from 'vitest';
import { openJobManager } from '../../src/main/jobManager';
import { remoteFs } from '../../src/main/rcloneClient';
import type { SyncJob } from '../../src/shared/types';
import { BUCKET, CRYPT_REMOTE, MEMORY_REMOTE, createCrypt, type ContractTarget } from './harness';

const SOURCE = `${BUCKET}/source`;
const DESTINATION = `${BUCKET}/destination`;
const KEPT = 'keep.txt';
const EXCLUDED = 'ignored.tmp';
const STALE = 'stale.txt';
const EXCLUDES = ['*.tmp'];
const STOP_TRANSFER_RATE = '128k';
const JOB_TIMEOUT_MS = 5_000;
const STOP_TEST_TIMEOUT_MS = 10_000;

function jobManager({ rc, daemon, configPath }: ContractTarget) {
  let jobs: SyncJob[] = [];
  return openJobManager({
    client: () => rc, isCurrentClient: (client) => client === rc,
    verifyIdentity: daemon?.verifyIdentity ?? (async () => {
      const { executeId } = await rc.call('job/list');
      if (!executeId) throw new Error('Missing contract daemon session ID.');
      return { configId: `attached:${JSON.stringify([rc.endpoint, configPath])}`, sessionId: executeId };
    }),
    platform: () => process.platform, hasRemote: (name) => [MEMORY_REMOTE, CRYPT_REMOTE].includes(name),
    jobs: () => jobs, save: (next) => { jobs = next; }, notify: () => undefined, change: () => undefined,
  });
}

function saveJob(manager: ReturnType<typeof jobManager>, mode: SyncJob['mode'], destination = remoteFs(MEMORY_REMOTE, DESTINATION)) {
  return manager.save({ name: `Contract ${mode}`, mode, source: remoteFs(MEMORY_REMOTE, SOURCE), destination,
    excludes: EXCLUDES, dryRunDefault: false, enabled: true });
}

async function expectJobFinished(manager: ReturnType<typeof jobManager>, id: number) {
  await expect.poll(async () => {
    await manager.poll();
    return manager.runs().find(({ rcloneJobId }) => rcloneJobId === id);
  }, { timeout: JOB_TIMEOUT_MS }).toMatchObject({ state: 'finished', error: null, finishedAt: expect.stringMatching(/\S/) });
}

export function registerJobContracts(target: () => ContractTarget) {
  it.each(['copy', 'sync'] as const)('sync/%s runs asynchronously and respects excludes', async (mode) => {
    const { rc, seedFile } = target();
    await seedFile(MEMORY_REMOTE, `${SOURCE}/${KEPT}`);
    await seedFile(MEMORY_REMOTE, `${SOURCE}/${EXCLUDED}`);
    await seedFile(MEMORY_REMOTE, `${DESTINATION}/${STALE}`);
    const manager = jobManager(target());
    const { id } = await saveJob(manager, mode);
    const { rcloneJobId } = await manager.runJob(id);
    expect(rcloneJobId).toBeGreaterThan(0);
    await expectJobFinished(manager, rcloneJobId);
    await expect(rc.call('job/status', { jobid: rcloneJobId })).resolves.toMatchObject({ finished: true, success: true, error: '' });
    expect((await rc.list(MEMORY_REMOTE, DESTINATION)).map(({ name }) => name).sort()).toEqual(mode === 'copy' ? [KEPT, STALE] : [KEPT]);
    await expect(rc.stat(MEMORY_REMOTE, `${SOURCE}/${EXCLUDED}`)).resolves.toMatchObject({ name: EXCLUDED });
  });

  it('sync/sync with DryRun neither copies files nor deletes destination-only files', async () => {
    const { rc, seedFile } = target();
    await seedFile(MEMORY_REMOTE, `${SOURCE}/${KEPT}`);
    await seedFile(MEMORY_REMOTE, `${DESTINATION}/${STALE}`);
    const manager = jobManager(target());
    const job = await saveJob(manager, 'sync');
    const run = await manager.runJob(job.id, { dryRun: true });
    expect(run.dryRun).toBe(true);
    await expectJobFinished(manager, run.rcloneJobId);
    expect((await rc.list(MEMORY_REMOTE, DESTINATION)).map(({ name }) => name)).toEqual([STALE]);
    await expect(rc.stat(MEMORY_REMOTE, `${SOURCE}/${KEPT}`)).resolves.toMatchObject({ name: KEPT });
  });

  it('async sync/move removes transferred files and keeps excluded source files', async () => {
    const { rc, seedFile } = target();
    await seedFile(MEMORY_REMOTE, `${SOURCE}/${KEPT}`);
    await seedFile(MEMORY_REMOTE, `${SOURCE}/${EXCLUDED}`);
    const request = {
      srcFs: remoteFs(MEMORY_REMOTE, SOURCE), dstFs: remoteFs(MEMORY_REMOTE, DESTINATION),
      createEmptySrcDirs: true, deleteEmptySrcDirs: true, _async: true, _filter: { ExcludeRule: EXCLUDES },
    };
    const { jobid, executeId } = await rc.call('sync/move', request);
    expect(jobid).toEqual(expect.any(Number));
    expect(executeId).toEqual(expect.stringMatching(/\S/));
    if (typeof jobid !== 'number') throw new Error('sync/move did not return a job ID.');
    await expect.poll(() => rc.call('job/status', { jobid }), { timeout: JOB_TIMEOUT_MS })
      .toMatchObject({ executeId, finished: true, success: true, error: '' });
    expect((await rc.list(MEMORY_REMOTE, DESTINATION)).map(({ name }) => name)).toEqual([KEPT]);
    await expect(rc.stat(MEMORY_REMOTE, `${SOURCE}/${KEPT}`)).resolves.toBeNull();
    await expect(rc.stat(MEMORY_REMOTE, `${SOURCE}/${EXCLUDED}`)).resolves.toMatchObject({ name: EXCLUDED });
  });

  it('job/stop cancels an active job without publishing a partial file', async () => {
    const { rc, seedFile } = target();
    await createCrypt(rc);
    await seedFile(MEMORY_REMOTE, `${SOURCE}/${KEPT}`);
    await rc.call('core/bwlimit', { rate: STOP_TRANSFER_RATE });
    const manager = jobManager(target());
    const job = await saveJob(manager, 'copy', remoteFs(CRYPT_REMOTE));
    const { rcloneJobId, runId } = await manager.runJob(job.id);
    const jobArgs = { jobid: rcloneJobId };
    await expect(rc.call('job/status', jobArgs)).resolves.toMatchObject({ finished: false });
    const call = vi.spyOn(rc, 'call');
    try {
      await manager.stopJob(runId);
      expect(call).toHaveBeenCalledWith('job/stop', jobArgs);
    } finally {
      call.mockRestore();
    }
    await expect.poll(() => rc.call('job/status', jobArgs), { timeout: JOB_TIMEOUT_MS }).toMatchObject({ finished: true });
    const status = await rc.call('job/status', jobArgs);
    expect.soft(status).toMatchObject({ executeId: expect.stringMatching(/\S/) });
    await manager.poll();
    const outcome = status.success ? { state: 'unknown', error: expect.stringMatching(/\S/) } : { state: 'stopped', error: null };
    expect.soft(manager.runs()).toContainEqual(expect.objectContaining({ rcloneJobId, ...outcome }));
    await expect.soft(rc.stat(CRYPT_REMOTE, KEPT)).resolves.toBeNull();
    await expect(rc.stat(MEMORY_REMOTE, `${SOURCE}/${KEPT}`)).resolves.toMatchObject({ name: KEPT });
  }, STOP_TEST_TIMEOUT_MS);
}
