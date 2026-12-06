import { mkdirSync, mkdtempDisposableSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonStatus, SyncJob } from '@shared/types';
import { openJobManager } from './jobManager';
import { openJobRunStore, type PersistedRun } from './jobRunStore';
import { RcloneClient } from './rcloneClient';

vi.mock('electron', () => ({ app: {}, safeStorage: {} }));

const draft = {
  id: 'backup', configId: 'config', name: 'Backup', mode: 'sync', source: 'drive:photos', destination: 'vault:backup',
  excludes: ['*.tmp'], dryRunDefault: true, enabled: true,
} satisfies SyncJob;

function fixture(initial: SyncJob[] = [draft], platform: string | null = 'linux', managed = false) {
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
  const endpoint = 'http://localhost:5572';
  let rc: RcloneClient | undefined = new RcloneClient(endpoint);
  let state: DaemonStatus['state'] = 'running';
  const disconnect = (nextState: DaemonStatus['state'] = 'stopped') => {
    rc = undefined;
    managed = false;
    state = nextState;
  };
  const reconnect = () => {
    state = 'running';
    return (rc = new RcloneClient(endpoint));
  };
  const setManaged = (value: boolean) => { managed = value; };
  const setState = (value: DaemonStatus['state']) => { state = value; };
  const verifyIdentity = vi.fn(async () => ({ configId: draft.configId, sessionId: status.executeId }));
  let stored: PersistedRun[] = [];
  const reopen = (store?: ReturnType<typeof openJobRunStore>) => openJobManager({
    verifyIdentity, managedProcess: () => managed,
    client: () => {
      if (!rc || state !== 'running') throw new Error('Connect to rclone first.');
      return rc;
    },
    isCurrentClient: (client) => client === rc,
    platform: () => platform,
    hasRemote: (name) => ['drive', 'vault', 'v'].includes(name),
    jobs: () => jobs, save: (value) => { jobs = value; }, notify, change,
    store: store ?? {
      load: () => structuredClone(stored),
      save: (runs) => { stored = structuredClone(runs); },
    },
  });
  return { manager: reopen(), reopen, fetch, status, listedJobs, notify, change, disconnect, reconnect, verifyIdentity, setManaged, setState };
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
    const { manager, fetch, status } = fixture();
    const oldRun = await manager.runJob(draft.id);
    status.executeId = 'replacement';
    const newRun = await manager.runJob(draft.id);
    expect(newRun.rcloneJobId).toBe(oldRun.rcloneJobId);
    expect(newRun.runId).not.toBe(oldRun.runId);

    fetch.mockClear();
    await expect(manager.stopJob(oldRun.runId)).rejects.toThrow('Reconnect to the rclone daemon that runs this job.');
    expect(fetch).not.toHaveBeenCalled();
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

  it('releases an active job when the managed daemon disconnects', async () => {
    const { manager, fetch, disconnect } = fixture([draft], 'linux', true);
    await manager.runJob(draft.id);
    disconnect();
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({
      state: 'unknown', error: 'The rclone connection ended before the job result was known.', finishedAt: expect.any(String),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('releases an active job when the managed process exits', async () => {
    const { manager, disconnect } = fixture([draft], 'linux', true);
    await manager.runJob(draft.id);
    disconnect('error');
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', finishedAt: expect.any(String) });
  });

  it('keeps a managed run controllable through a daemon error', async () => {
    const { manager, setState } = fixture([draft], 'linux', true);
    const { runId } = await manager.runJob(draft.id);
    setState('error');
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'reconnecting', finishedAt: null });
    setState('running');
    await manager.stopJob(runId);
    await manager.poll();
    expect(manager.runs()[0]?.state).toBe('stopped');
  });

  it('keeps an attached run active while disconnected', async () => {
    const { manager, disconnect } = fixture();
    const { runId } = await manager.runJob(draft.id);
    disconnect();
    await manager.poll();
    expect(manager.runs()).toEqual([expect.objectContaining({
      runId, state: 'reconnecting', error: 'Waiting for the rclone daemon.', finishedAt: null,
    })]);
  });

  it('keeps an attached run stoppable after a managed daemon disconnects', async () => {
    const { manager, disconnect, reconnect, setManaged, verifyIdentity } = fixture();
    const { runId } = await manager.runJob(draft.id);
    setManaged(true);
    reconnect();
    verifyIdentity.mockResolvedValueOnce({ configId: 'managed-config', sessionId: 'managed-daemon' });
    await manager.poll();
    disconnect();
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'reconnecting', finishedAt: null });
    setManaged(false);
    reconnect();
    await manager.stopJob(runId);
    await manager.poll();
    expect(manager.runs()[0]?.state).toBe('stopped');
  });

  it('keeps a managed run active when the identity probe times out', async () => {
    const { manager, verifyIdentity } = fixture([draft], 'linux', true);
    await manager.runJob(draft.id);
    verifyIdentity.mockRejectedValueOnce(new Error('Identity probe timed out'));
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'reconnecting', error: 'Waiting for rclone job status.', finishedAt: null });
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'running', error: null });
  });

  it('ignores a failed identity probe from a replaced client', async () => {
    const { manager, reconnect, status, verifyIdentity } = fixture([draft], 'linux', true);
    const oldRun = await manager.runJob(draft.id);
    let rejectProbe!: (error: Error) => void;
    verifyIdentity.mockReturnValueOnce(new Promise((_, reject) => { rejectProbe = reject; }));
    const polling = manager.poll();
    reconnect();
    status.executeId = 'replacement';
    const newRun = await manager.runJob(draft.id);
    rejectProbe(new Error('Identity probe failed'));
    await polling;
    expect(manager.runs()).toEqual([newRun, oldRun]);
  });

  it('finishes an attached run through the replacement client', async () => {
    const { manager, status, disconnect, reconnect } = fixture();
    const { runId, rcloneJobId } = await manager.runJob(draft.id);
    disconnect();
    await manager.poll();
    const call = vi.spyOn(reconnect(), 'call');
    status.finished = status.success = true;
    await manager.poll();
    expect(call).toHaveBeenCalledWith('job/status', { jobid: rcloneJobId });
    expect(manager.runs()).toEqual([expect.objectContaining({ runId, state: 'finished', error: null })]);
  });

  it.each([
    { restarted: false, state: 'finished' },
    { restarted: true, state: 'unknown' },
  ])('restores a stored attached run and reconciles it to $state', async ({ restarted, state }) => {
    const { manager, reopen, status } = fixture();
    const run = await manager.runJob(draft.id);
    const restored = reopen();
    expect(restored.runs()).toEqual([{ ...run, state: 'reconnecting', error: 'Waiting for the rclone daemon.' }]);

    if (restarted) status.executeId = 'replacement';
    status.finished = status.success = true;
    await restored.poll();
    expect(restored.runs()).toEqual([expect.objectContaining({ runId: run.runId, state })]);
    expect(reopen().runs()).toEqual([]);
  });

  it('stops and completes a restored run when saving fails', async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'ludyrudy-job-runs-'));
    using log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = join(directory.path, 'job-runs.json');
    const store = openJobRunStore(file);
    const { reopen, fetch } = fixture();
    const { runId } = await reopen(store).runJob(draft.id);
    const restored = reopen(store);
    unlinkSync(file);
    mkdirSync(file);

    await restored.stopJob(runId);
    expect(new URL(String(fetch.mock.lastCall?.[0])).pathname).toBe('/job/stop');
    await restored.poll();
    expect(restored.runs()).toEqual([expect.objectContaining({ runId, state: 'stopped' })]);
    expect(log).toHaveBeenCalledWith('[job-runs]', expect.stringContaining('rename'));
  });

  it('stops an attached run through the replacement client', async () => {
    const { manager, disconnect, reconnect } = fixture();
    const { runId, rcloneJobId } = await manager.runJob(draft.id);
    disconnect();
    await manager.poll();
    const call = vi.spyOn(reconnect(), 'call');
    await manager.stopJob(runId);
    expect(call).toHaveBeenCalledWith('job/stop', { jobid: rcloneJobId });
  });

  it('reports an unknown outcome after reconnecting to a restarted daemon', async () => {
    const { manager, status, disconnect, reconnect } = fixture();
    const { runId } = await manager.runJob(draft.id);
    disconnect();
    await manager.poll();
    status.executeId = 'replacement';
    const call = vi.spyOn(reconnect(), 'call');
    await manager.poll();
    expect(call).not.toHaveBeenCalled();
    expect(manager.runs()).toEqual([expect.objectContaining({
      runId, state: 'unknown', error: 'The rclone daemon restarted before the job result was known.',
    })]);
  });

  it('reports an unknown outcome when the same daemon no longer lists the job', async () => {
    const { manager, listedJobs, notify } = fixture();
    await manager.runJob(draft.id);
    listedJobs.length = 0;
    await manager.poll();
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', finishedAt: expect.any(String) });
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(['poll', 'stop'])('never sends a stale job ID to a new session on %s', async (action) => {
    const { manager, fetch, status, notify, verifyIdentity } = fixture();
    const { runId } = await manager.runJob(draft.id);
    verifyIdentity.mockResolvedValueOnce({ configId: draft.configId, sessionId: status.executeId });
    status.executeId = 'other';
    fetch.mockClear();
    if (action === 'poll') await manager.poll();
    else await expect(manager.stopJob(runId)).rejects.toThrow('Reconnect to the rclone daemon that runs this job.');
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/job/list']);
    expect(manager.runs()[0]).toMatchObject({ state: 'unknown', error: expect.stringContaining('restarted') });
    expect(notify).not.toHaveBeenCalled();
  });
});
