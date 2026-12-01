import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncJob } from '@shared/types';
import { openJobManager } from './jobManager';
import { RcloneClient } from './rcloneClient';

const draft: SyncJob = {
  id: 'backup', configId: 'config', name: 'Backup', mode: 'sync', source: 'drive:photos', destination: 'vault:backup',
  excludes: ['*.tmp'], dryRunDefault: true, enabled: true,
};

function fixture(initial: SyncJob[] = [draft], platform: string | null = 'linux') {
  const status = { finished: false, success: false, executeId: 'daemon', error: '' };
  const listedJobs = [16];
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
    switch (new URL(String(input)).pathname) {
      case '/sync/sync':
      case '/sync/copy': return Response.json({ jobid: 16, executeId: status.executeId });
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
  const verifyIdentity = vi.fn().mockResolvedValue({ configId: draft.configId, sessionId: status.executeId });
  const manager = openJobManager({
    verifyIdentity,
    client: () => rc, isCurrentClient: (client) => current && client === rc,
    platform: () => platform,
    hasRemote: (name) => ['drive', 'vault', 'v'].includes(name),
    jobs: () => jobs, save: (value) => { jobs = value; }, notify, change,
  });
  return { manager, fetch, status, listedJobs, notify, change, disconnect, verifyIdentity };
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
    const job = await manager.save({ ...draft, id: undefined, source, destination });
    expect(job).toMatchObject({ source: srcFs, destination: dstFs });
    await manager.runJob(job.id);
    const write = fetch.mock.calls.find(([url]) => String(url).endsWith('/sync/sync'));
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ srcFs, dstFs });
  });

  it.each(['/Pictures', '\\Pictures', 'C:Pictures', '\\\\server'])('rejects Windows paths missing their drive or share (%s)', async (source) => {
    const { manager } = fixture([], 'win32');
    await expect(manager.save({ ...draft, id: undefined, source })).rejects.toThrow('absolute path on the daemon host');
  });

  it('rejects a foreign drive path without a matching configured remote', async () => {
    const { manager } = fixture([], 'linux');
    await expect(manager.save({ ...draft, id: undefined, source: 'C:\\Pictures' })).rejects.toThrow('absolute path on the daemon host');
  });

  it('owns job bindings and rejects malformed or identical paths', async () => {
    const { manager, verifyIdentity } = fixture([]);
    const { id: _, ...input } = draft;
    const injected = { configId: 'injected' };
    await expect(manager.save({ ...input, destination: ':s3,token=x:' })).rejects.toThrow('configured remote path');
    await expect(manager.save({ ...input, destination: input.source })).rejects.toThrow('same');
    const job = await manager.save({ ...input, ...injected });
    expect(job.configId).toBe(draft.configId);
    const saved = manager.list().length;
    verifyIdentity.mockRejectedValueOnce(new Error('Disconnected'));
    await expect(manager.save(input)).rejects.toThrow('Disconnected');
    expect(manager.list()).toHaveLength(saved);
    await expect(manager.save({ ...job, mode: 'copy', ...injected })).resolves.toMatchObject({ mode: 'copy', configId: draft.configId });
    manager.delete(job.id);
    expect(manager.list()).toHaveLength(saved - 1);
  });

  it('renames an existing job with its saved absolute paths while offline', async () => {
    const job = { ...draft, source: '/srv/photos', destination: '/srv/backup' };
    const { manager } = fixture([job], null);
    const renamed = { ...job, name: 'Renamed backup' };
    await expect(manager.save(renamed)).resolves.toEqual(renamed);
    expect(manager.list()).toEqual([renamed]);
  });

  it.each(['source', 'destination'] as const)('rejects changing an existing job %s to a new absolute path while offline', async (field) => {
    const job = { ...draft, source: '/srv/photos', destination: '/srv/backup' };
    const { manager } = fixture([job], null);
    await expect(manager.save({ ...job, name: 'Renamed backup', [field]: '/srv/new-location' }))
      .rejects.toThrow('absolute path on the daemon host');
    expect(manager.list()).toEqual([job]);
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
    const { runId } = await manager.runJob(draft.id, { dryRun: false });
    expect(new URL(String(fetch.mock.lastCall?.[0])).pathname).toBe('/sync/copy');
    expect(manager.runs()[0]?.dryRun).toBe(false);
    await manager.stopJob(runId);
    expect(new URL(String(fetch.mock.lastCall?.[0])).pathname).toBe('/job/stop');
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'stopped', error: null });
    expect(notify).not.toHaveBeenCalled();
  });

  it('stops only the selected run when a replacement process reuses its rclone job ID', async () => {
    const { manager, fetch, status, verifyIdentity } = fixture();
    const oldRun = await manager.runJob(draft.id);
    status.executeId = 'replacement';
    verifyIdentity.mockResolvedValue({ configId: draft.configId, sessionId: status.executeId });
    const newRun = await manager.runJob(draft.id);
    expect(newRun.rcloneJobId).toBe(oldRun.rcloneJobId);
    expect(newRun.runId).not.toBe(oldRun.runId);

    fetch.mockClear();
    await manager.stopJob(oldRun.runId);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/job/list']);
    await manager.stopJob(newRun.runId);
    expect(new URL(String(fetch.mock.lastCall?.[0])).pathname).toBe('/job/stop');
    await manager.poll();
    expect(manager.runs()).toEqual([
      expect.objectContaining({ runId: newRun.runId, state: 'stopped' }),
      expect.objectContaining({ runId: oldRun.runId, state: 'unknown' }),
    ]);
  });

  it('preserves a job failure that races with a stop request', async () => {
    const { manager, status, notify } = fixture();
    const { rcloneJobId, runId } = await manager.runJob(draft.id);
    await manager.stopJob(runId);
    status.error = 'directory not found';
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({
      rcloneJobId, state: 'failed', error: 'The directory was not found. Check the remote path.',
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith('jobFailed', 'Job failed', draft.name);
  });

  it('records an unknown outcome when rclone reports success after a stop request', async () => {
    const { manager, status, notify } = fixture();
    const { rcloneJobId, runId } = await manager.runJob(draft.id);
    await manager.stopJob(runId);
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

  it('keeps a job stoppable after connection failures and recovers its running state', async () => {
    const { manager, fetch, notify } = fixture();
    const { runId } = await manager.runJob(draft.id);
    for (let attempt = 0; attempt < 4; attempt++) {
      fetch.mockRejectedValueOnce(new Error('Temporary list failure'));
      await manager.poll();
    }
    expect(manager.runs()[0]).toMatchObject({ state: 'reconnecting', finishedAt: null });
    expect(notify).not.toHaveBeenCalled();
    await expect(manager.runJob(draft.id)).rejects.toThrow('already running');

    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'running', error: null });
    fetch.mockRejectedValueOnce(new Error('Temporary status failure'));
    await manager.poll();
    await manager.stopJob(runId);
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

  it('reports an unknown outcome when the same daemon no longer lists the job', async () => {
    const { manager, fetch, listedJobs, notify } = fixture();
    await manager.runJob(draft.id);
    listedJobs.length = 0;
    fetch.mockImplementationOnce(fetch.getMockImplementation()!).mockRejectedValueOnce(new Error('Status unavailable'));
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', finishedAt: expect.any(String) });
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(['poll', 'stop'])('never sends a stale job ID to a new session on %s', async (action) => {
    const { manager, fetch, status, notify } = fixture();
    const { runId } = await manager.runJob(draft.id);
    status.executeId = 'other';
    fetch.mockClear();
    await (action === 'poll' ? manager.poll() : manager.stopJob(runId));
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/job/list']);
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', error: expect.stringContaining('restarted') });
    expect(notify).not.toHaveBeenCalled();
  });
});
