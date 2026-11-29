import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncJob } from '@shared/types';
import { openJobManager } from './jobManager';
import { RcloneClient } from './rcloneClient';

const draft: SyncJob = {
  id: 'backup', name: 'Backup', mode: 'sync', source: 'drive:photos', destination: 'vault:backup',
  excludes: ['*.tmp'], dryRunDefault: true, enabled: true,
};

function fixture(initial: SyncJob[] = [draft], platform: string | null = 'linux') {
  const status = { finished: false, success: false, executeId: 'daemon', error: '' };
  const listedJobs = [16];
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
    switch (new URL(String(input)).pathname) {
      case '/sync/sync':
      case '/sync/copy': return Response.json({ jobid: 16, executeId: 'daemon' });
      case '/job/list': return Response.json({ executeId: status.executeId, jobids: listedJobs });
      case '/job/status': return Response.json(status);
      case '/job/stop':
        status.finished = true;
        status.error = 'context canceled';
        return Response.json({});
      default: return Response.json({}, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  let jobs = initial;
  const notify = vi.fn();
  const change = vi.fn();
  const rc = new RcloneClient('http://localhost:5572');
  let current = true;
  const disconnect = () => { current = false; };
  const manager = openJobManager({
    client: () => rc, isCurrentClient: (client) => current && client === rc,
    platform: () => platform,
    hasRemote: (name) => ['drive', 'vault', 'v'].includes(name),
    jobs: () => jobs, save: (value) => { jobs = value; }, notify, change,
  });
  return { manager, fetch, status, listedJobs, notify, change, disconnect };
}

afterEach(() => vi.unstubAllGlobals());

describe('JobManager', () => {
  it.each([
    ['win32', 'C:\\Pictures', '\\\\server\\share\\photos', 'C:\\Pictures', '\\\\server\\share\\photos'],
    ['win32', '//server/share/photos', 'vault:backup', '\\\\server\\share\\photos', 'vault:backup'],
    ['linux', '/srv/photos', 'v:backup', '/srv/photos', 'v:backup'],
    ['linux', '/srv/photos/', 'v:/backup', '/srv/photos', 'v:/backup'],
  ])('uses %s daemon path syntax when saving and running a job', async (platform, source, destination, srcFs, dstFs) => {
    const { manager, fetch } = fixture([], platform);
    const job = manager.save({ ...draft, id: undefined, source, destination });
    expect(job).toMatchObject({ source: srcFs, destination: dstFs });
    await manager.runJob(job.id);
    const write = fetch.mock.calls.find(([url]) => String(url).endsWith('/sync/sync'));
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ srcFs, dstFs });
  });

  it.each(['/Pictures', '\\Pictures', 'C:Pictures', '\\\\server'])('rejects Windows paths missing their drive or share (%s)', (source) => {
    const { manager } = fixture([], 'win32');
    expect(() => manager.save({ ...draft, id: undefined, source })).toThrow('absolute path on the daemon host');
  });

  it('rejects a foreign drive path without a matching configured remote', () => {
    const { manager } = fixture([], 'linux');
    expect(() => manager.save({ ...draft, id: undefined, source: 'C:\\Pictures' })).toThrow('absolute path on the daemon host');
  });

  it('persists job changes and rejects malformed or identical endpoints', () => {
    const { manager } = fixture([]);
    const { id: _, ...input } = draft;
    expect(() => manager.save({ ...input, destination: ':s3,token=x:' })).toThrow('configured remote path');
    expect(() => manager.save({ ...input, destination: input.source })).toThrow('same');
    const job = manager.save(input);
    expect(manager.save({ ...job, mode: 'copy' }).mode).toBe('copy');
    manager.delete(job.id);
    expect(manager.list()).toEqual([]);
  });

  it('dispatches async jobs, polls status and emits one completion notice', async () => {
    const { manager, fetch, status, notify, change } = fixture();
    await expect(manager.runJob(draft.id)).resolves.toMatchObject({ dryRun: true, state: 'running', rcloneJobId: 16 });
    await expect(manager.runJob(draft.id)).rejects.toThrow('already running');
    const [url, opts] = fetch.mock.lastCall!;
    expect(new URL(String(url)).pathname).toBe('/sync/sync');
    expect(JSON.parse(String(opts?.body))).toEqual({
      srcFs: draft.source, dstFs: draft.destination, _async: true, _config: { DryRun: true }, _filter: { ExcludeRule: draft.excludes },
    });
    await manager.poll();
    expect(manager.runs()[0]?.state).toBe('running');
    status.finished = status.success = true;
    await manager.poll();
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'finished', error: null, finishedAt: expect.any(String) });
    expect(notify).toHaveBeenCalledExactlyOnceWith('jobCompleted', 'Job completed', 'Backup');
    expect(change).toHaveBeenCalledTimes(2);
  });

  it('stops a running copy and uses the explicit dry-run override', async () => {
    const { manager, fetch, notify } = fixture([{ ...draft, mode: 'copy' }]);
    await manager.runJob(draft.id, { dryRun: false });
    expect(new URL(String(fetch.mock.lastCall?.[0])).pathname).toBe('/sync/copy');
    expect(manager.runs()[0]?.dryRun).toBe(false);
    await manager.stopJob(16);
    expect(new URL(String(fetch.mock.lastCall?.[0])).pathname).toBe('/job/stop');
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'stopped', error: null });
    expect(notify).not.toHaveBeenCalled();
  });

  it('preserves a job failure that races with a stop request', async () => {
    const { manager, status, notify } = fixture();
    const { rcloneJobId } = await manager.runJob(draft.id);
    await manager.stopJob(rcloneJobId);
    status.error = 'directory not found';
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({
      rcloneJobId, state: 'failed', error: 'The directory was not found. Check the remote path.',
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith('jobFailed', 'Job failed', draft.name);
  });

  it('records an unknown outcome when rclone reports success after a stop request', async () => {
    const { manager, status, notify } = fixture();
    const { rcloneJobId } = await manager.runJob(draft.id);
    await manager.stopJob(rcloneJobId);
    status.success = true;
    await manager.poll();
    expect(manager.runs()).toEqual([expect.objectContaining({
      rcloneJobId, state: 'unknown', error: 'Stop was requested, but rclone reported success. Check the destination.',
    })]);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ['directory not found', 'The directory was not found. Check the remote path.'],
    [crypto.randomUUID(), 'rclone reported a job failure.'],
  ])('shows only classified details for failed jobs', async (daemonError, error) => {
    const { manager, status } = fixture();
    await manager.runJob(draft.id);
    status.finished = true;
    status.error = daemonError;
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'failed', error });
  });

  it('keeps a job stoppable after status failures and recovers its running state', async () => {
    const { manager, fetch, notify } = fixture();
    await manager.runJob(draft.id);
    for (let attempt = 0; attempt < 4; attempt++) {
      fetch.mockRejectedValueOnce(new Error('Temporary status failure')).mockRejectedValueOnce(new Error('Temporary list failure'));
      await manager.poll();
    }
    expect(manager.runs()[0]).toMatchObject({ state: 'reconnecting', finishedAt: null });
    expect(notify).not.toHaveBeenCalled();
    await expect(manager.runJob(draft.id)).rejects.toThrow('already running');

    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'running', error: null });
    fetch.mockRejectedValueOnce(new Error('Temporary status failure'));
    await manager.poll();
    await manager.stopJob(16);
    await manager.poll();
    expect(manager.runs()[0]?.state).toBe('stopped');
  });

  it('releases an active job when the client is no longer current', async () => {
    const { manager, fetch, disconnect } = fixture();
    await manager.runJob(draft.id);
    disconnect();
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', finishedAt: expect.any(String) });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a restart when job status fails and job list reports another execution', async () => {
    const { manager, fetch, status } = fixture();
    await manager.runJob(draft.id);
    status.executeId = 'new daemon';
    fetch.mockRejectedValueOnce(new Error('Job status unavailable'));
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'failed', error: 'The rclone daemon restarted.' });
  });

  it('reports an unknown outcome when the same daemon no longer lists the job', async () => {
    const { manager, fetch, listedJobs, notify } = fixture();
    await manager.runJob(draft.id);
    listedJobs.length = 0;
    fetch.mockRejectedValueOnce(new Error('Status unavailable'));
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', finishedAt: expect.any(String) });
    expect(notify).not.toHaveBeenCalled();
  });

  it('emits a safe failure when the daemon instance changes', async () => {
    const { manager, status, notify } = fixture();
    await manager.runJob(draft.id);
    status.executeId = 'other';
    await expect(manager.stopJob(16)).rejects.toThrow('restarted');
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'failed', error: 'The rclone daemon restarted.' });
    expect(notify).toHaveBeenCalledExactlyOnceWith('jobFailed', 'Job failed', 'Backup');
  });
});
