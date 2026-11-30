import { attachedDaemon, fixture, recordPolling } from './rcloneSupervisorTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { type AppSnapshot } from '@shared/ipc';
import { INVENTORY_REFRESH_INTERVAL_MS, TELEMETRY_POLL_INTERVAL_MS } from './rcloneSupervisor';

describe('RcloneSupervisor', () => {
  it('scans inventory twice and skips unchanged snapshots in an idle minute', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const change = vi.fn();
    const daemon = attachedDaemon(change);
    await daemon.start();
    fetch.mockClear();
    change.mockClear();
    const { samples, stop } = recordPolling(daemon);
    const minute = 60_000;

    await vi.advanceTimersByTimeAsync(minute);
    stop();
    const methods = fetch.mock.calls.map(([url]) => new URL(String(url)).pathname);
    expect(methods).toHaveLength(48);
    expect(methods.filter((method) => method === '/config/dump')).toHaveLength(2);
    expect(methods.filter((method) => method === '/job/list')).toHaveLength(4);
    expect(methods.filter((method) => method === '/core/bwlimit')).toHaveLength(2);
    expect(methods.filter((method) => method === '/core/stats')).toHaveLength(30);
    expect(samples).toEqual([]);
    expect(change).not.toHaveBeenCalled();
  });

  it('publishes every active transfer tick even when progress is unchanged', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) => {
      const response = await fallback(url, init);
      if (!String(url).endsWith('/core/stats')) return response;
      const stats = await response.json() as AppSnapshot['stats'];
      return Response.json({ ...stats, transferring: [{ name: 'archive.tar', size: 1024 }] });
    });
    const daemon = attachedDaemon();
    await daemon.start();
    const { samples, stop } = recordPolling(daemon);

    await vi.advanceTimersByTimeAsync(2 * TELEMETRY_POLL_INTERVAL_MS);
    stop();
    expect(samples.map(({ at }) => at)).toEqual([TELEMETRY_POLL_INTERVAL_MS, 2 * TELEMETRY_POLL_INTERVAL_MS]);
    expect(samples[0]?.snapshot.stats).toEqual(samples[1]?.snapshot.stats);
  });

  it('compares with explicit publications and ignores log-only changes', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const daemon = attachedDaemon();
    await daemon.start();
    let logs: AppSnapshot['logs'] = [];
    const { samples, publish, stop } = recordPolling(daemon, { current: () => ({ ...daemon.current(), logs }) });
    fetch.mockResolvedValueOnce(Response.json({ rate: '1Mi' }));
    await expect(daemon.bandwidthLimit('1Mi')).resolves.toBe('1Mi');
    publish();
    logs = [{ ts: '2026-01-01T00:00:00Z', level: 'info', message: 'A log', source: 'app' }];

    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_INTERVAL_MS);
    stop();
    expect(samples).toHaveLength(1);
  });

  it('publishes each telemetry tick while job status is pending and publishes job completion immediately', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    fetch.mockClear();
    let finishJob!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finishJob = resolve; });
    fetch.mockImplementation((url, init) => {
      const method = new URL(String(url)).pathname;
      if (method === '/job/status') return pending;
      if (method === '/core/stats') return Promise.resolve(Response.json({ ...daemon.current().stats, bytes: Date.now() }));
      return fallback(url, init);
    });
    const finishedAt = '2026-01-01T00:00:01Z';
    let job: AppSnapshot['jobRuns'][number] = {
      runId: 'backup-run', jobId: 'backup', rcloneJobId: 1, state: 'running', error: null, dryRun: false,
      startedAt: '2026-01-01T00:00:00Z', finishedAt: null,
    };
    const pollJobs = vi.fn(async () => {
      const status = await daemon.client().call('job/status', { jobid: 1 });
      if (status.finished) job = { ...job, state: 'finished', finishedAt };
    });
    const { samples, stop } = recordPolling(daemon, { pollJobs, current: () => ({ ...daemon.current(), jobRuns: [job] }) });

    await vi.advanceTimersByTimeAsync(2 * TELEMETRY_POLL_INTERVAL_MS);
    const methods = fetch.mock.calls.map(([url]) => new URL(String(url)).pathname);
    expect(methods.filter((method) => method === '/job/status')).toHaveLength(1);
    expect(methods.filter((method) => method === '/core/stats')).toHaveLength(2);
    expect(pollJobs).toHaveBeenCalledTimes(1);
    expect(samples.map(({ at, snapshot }) => [at, snapshot.stats?.bytes, snapshot.jobRuns[0]?.state])).toEqual([
      [TELEMETRY_POLL_INTERVAL_MS, TELEMETRY_POLL_INTERVAL_MS, 'running'],
      [2 * TELEMETRY_POLL_INTERVAL_MS, 2 * TELEMETRY_POLL_INTERVAL_MS, 'running'],
    ]);
    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_INTERVAL_MS / 2);
    finishJob(Response.json({ finished: true, success: true }));
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(samples).toHaveLength(3);
    expect(samples.at(-1)).toMatchObject({ at: Date.now(), snapshot: { jobRuns: [{ state: 'finished' }] } });
  });

  it('publishes telemetry when job polling fails', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const daemon = attachedDaemon();
    await daemon.start();
    const failure = new Error('Job poll failed');
    const pollJobs = vi.fn<() => Promise<void>>().mockRejectedValue(failure);
    const bytes = 1024;
    fetch.mockResolvedValueOnce(Response.json({ ...daemon.current().stats, bytes }));
    const { samples, stop } = recordPolling(daemon, { pollJobs });

    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_INTERVAL_MS);
    stop([failure]);
    expect(samples.map(({ snapshot }) => snapshot.stats?.bytes)).toEqual([bytes]);
  });

  it('skips telemetry and job work while stopped or starting', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const daemon = attachedDaemon();
    const pollJobs = vi.fn(async () => undefined);
    const { samples, stop } = recordPolling(daemon, { pollJobs });
    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_INTERVAL_MS);
    expect(fetch).not.toHaveBeenCalled();

    let releaseSession!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { releaseSession = resolve; });
    fetch.mockReturnValueOnce(pending);
    const start = daemon.start();
    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_INTERVAL_MS);
    expect(daemon.current().daemon.state).toBe('starting');
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/job/list']);
    expect(pollJobs).not.toHaveBeenCalled();
    expect(samples).toEqual([]);
    releaseSession(Response.json({ jobids: [], executeId: 'fixture-session' }));
    await start;
    stop();
  });

  it.each(['/config/dump', '/mount/listmounts'])('publishes transfer updates while %s stalls', async (stalledMethod) => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const stallLength = 5_000;
    const stalled = vi.fn();
    fetch.mockImplementation(async (url, init) => {
      const method = new URL(String(url)).pathname;
      if (method === stalledMethod) {
        stalled();
        await new Promise<void>((resolve) => setTimeout(resolve, stallLength));
      }
      const response = await fallback(url, init);
      if (method !== '/core/stats') return response;
      const stats = await response.json() as Record<string, unknown>;
      return Response.json({ ...stats, bytes: Date.now() });
    });
    const { samples, stop } = recordPolling(daemon);

    await vi.advanceTimersByTimeAsync(INVENTORY_REFRESH_INTERVAL_MS + stallLength);
    stop();
    expect(stalled).toHaveBeenCalledTimes(1);
    const duringStall = samples.filter(({ at }) => at >= INVENTORY_REFRESH_INTERVAL_MS);
    expect(duringStall).toHaveLength(3);
    expect(duringStall.map(({ snapshot }) => snapshot.stats?.bytes)).toEqual(duringStall.map(({ at }) => at));
  });

  it('publishes an external config edit as soon as a slow inventory refresh finishes', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const { samples, stop } = recordPolling(daemon);
    await vi.advanceTimersByTimeAsync(INVENTORY_REFRESH_INTERVAL_MS);
    const editedAt = Date.now();
    const initialRevision = daemon.current().remoteRevision;
    const scanDelay = TELEMETRY_POLL_INTERVAL_MS / 2;
    fetch.mockImplementation(async (url, init) => {
      if (!String(url).endsWith('/config/dump')) return fallback(url, init);
      await new Promise<void>((resolve) => setTimeout(resolve, scanDelay));
      return Response.json({ drive: { type: 's3', region: 'us-east-1' } });
    });

    await vi.advanceTimersByTimeAsync(INVENTORY_REFRESH_INTERVAL_MS);
    expect(samples).toEqual([]);
    await vi.advanceTimersByTimeAsync(scanDelay);
    stop();
    expect(samples).toHaveLength(1);
    expect(samples[0]?.at).toBe(editedAt + INVENTORY_REFRESH_INTERVAL_MS + scanDelay);
    expect(samples[0]?.snapshot.remoteRevision).toBeGreaterThan(initialRevision);
    expect(samples[0]?.snapshot.remotes[0]?.config.region).toBe('us-east-1');
  });
});
