import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { linkSync, readFileSync, rmSync, statSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ipcMain } from 'electron';
import { INVOKE, type AppSnapshot } from '@shared/ipc';
import { normalizeSettings } from '@shared/settings';
import { acquireConfigLease, resolveCanonicalConfigPath } from './configLock';
import { registerIpc } from './ipc';
import { openJobManager } from './jobManager';
import { openMountManager } from './mountManager';
import { openAuth } from './rcloneAuth';
import { createSnapshotPublisher, INVENTORY_REFRESH_INTERVAL_MS, openDaemon, startPolling, TELEMETRY_POLL_INTERVAL_MS } from './rcloneSupervisor';
import { openRemotes } from './remoteService';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  argument: vi.fn<(name: string) => string | undefined>(),
  settings: vi.fn(),
  password: vi.fn(),
  profileFile: vi.fn(),
  localVersion: vi.fn<() => Promise<string | null>>(),
  handle: vi.fn<typeof ipcMain.handle>(),
  sender: { mainFrame: {} },
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0.0.0' },
  ipcMain: { handle: mocks.handle, on: vi.fn() }, dialog: {}, shell: {},
}));
vi.mock('./updater', () => ({ updates: { status: vi.fn(), check: vi.fn(), download: vi.fn(), quitAndInstall: vi.fn() } }));
vi.mock('./window', () => ({ mainWindow: () => ({ webContents: mocks.sender }), isQuitting: () => false }));
vi.mock('node:child_process', async (importOriginal) => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: mocks.spawn }));
vi.mock('node:timers/promises', { spy: true });
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, linkSync: vi.fn(fs.linkSync), readFileSync: vi.fn(fs.readFileSync), rmSync: vi.fn(fs.rmSync) };
});
vi.mock('./paths', () => ({
  argument: mocks.argument, profileFile: mocks.profileFile,
  resolveRclone: () => ({ binaryPath: '/bundled/rclone', binarySource: 'bundled' }),
}));
vi.mock('./prereqs', () => ({
  mountBackend: () => ({ available: true, name: 'FUSE', details: '', installUrl: '' }),
  localVersion: mocks.localVersion,
}));
vi.mock('./settingsStore', () => ({ getSettings: mocks.settings, readConfigPassword: mocks.password }));

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 12;
  kill = vi.fn(() => { this.close(); return true; });

  close(): void {
    this.stdout.end();
    this.stderr.end();
    this.emit('close', 0);
  }
}

function fixture(quit: () => void = () => {}, os?: string) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
    switch (new URL(String(input)).pathname) {
      case '/core/version': return Response.json({ version: 'v1.76.0', os });
      case '/core/pid': return Response.json({ pid: 12 });
      case '/config/listremotes': return Response.json({ remotes: ['drive'] });
      case '/config/dump': return Response.json({ drive: { type: 'drive' } });
      case '/mount/listmounts': return Response.json({ mountPoints: [] });
      case '/mount/types': return Response.json({ mountTypes: ['cmount', 'nfsmount'] });
      case '/core/stats': return Response.json({ bytes: 0, totalBytes: 0, speed: 0, eta: null, transfers: 0, totalTransfers: 0, checks: 0, errors: 0 });
      case '/core/bwlimit': return Response.json({ rate: 'off' });
      case '/core/quit': quit(); return Response.json({});
      default: return Response.json({});
    }
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function attachedDaemon(change?: () => void) {
  mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
  return openDaemon({ change });
}

function registerDaemonIpc(daemon: ReturnType<typeof openDaemon>) {
  const send = vi.fn<(snapshot: AppSnapshot) => void>();
  const publisher = createSnapshotPublisher(daemon.current, send);
  publisher.publish();
  send.mockClear();
  const auth = openAuth(vi.fn());
  const context = { ...daemon, platform: () => daemon.current().daemon.hostPlatform, notify: vi.fn() };
  registerIpc({
    daemon, auth, remotes: openRemotes(context, auth),
    jobs: openJobManager({ ...context, jobs: () => [], save: vi.fn(), hasRemote: () => true, change: vi.fn() }),
    mounts: openMountManager({
      ...context, profiles: () => [], save: vi.fn(), defaults: () => 'off',
      managed: () => false, mountBackendAvailable: () => true, reveal: vi.fn(),
    }),
    current: daemon.current, refresh: daemon.refresh, ...publisher, sendNotice: vi.fn(),
  });
  const event = { sender: mocks.sender, senderFrame: mocks.sender.mainFrame } as Electron.IpcMainInvokeEvent;
  return {
    send,
    invoke: (channel: string, ...args: unknown[]) => mocks.handle.mock.calls.find(([method]) => method === channel)![1](event, ...args),
  };
}

function recordPolling(
  daemon: ReturnType<typeof openDaemon>,
  { pollJobs = () => Promise.resolve(), current = daemon.current } = {},
) {
  const samples: { at: number; snapshot: AppSnapshot }[] = [];
  const errors: unknown[] = [];
  const publisher = createSnapshotPublisher(current, (snapshot) => samples.push({ at: Date.now(), snapshot }));
  publisher.publish();
  samples.length = 0;
  const stop = startPolling(daemon, pollJobs, publisher, (error) => { errors.push(error); });
  return { samples, publish: publisher.publish, stop: (expectedErrors: unknown[] = []) => { stop(); expect(errors).toEqual(expectedErrors); } };
}

let directory: string;
beforeEach(async () => {
  vi.resetAllMocks();
  directory = await mkdtemp(join(process.cwd(), '.supervisor-test-'));
  mocks.profileFile.mockImplementation((name: string) => join(directory, name));
  mocks.settings.mockReturnValue(normalizeSettings(undefined));
  mocks.localVersion.mockResolvedValue('v1.76.0');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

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
    expect(methods).toHaveLength(44);
    expect(methods.filter((method) => method === '/config/dump')).toHaveLength(2);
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
      jobId: 'backup', rcloneJobId: 1, state: 'running', error: null, dryRun: false,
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

    let releaseVersion!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { releaseVersion = resolve; });
    fetch.mockReturnValueOnce(pending);
    const start = daemon.start();
    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_INTERVAL_MS);
    expect(daemon.current().daemon.state).toBe('starting');
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/core/version']);
    expect(pollJobs).not.toHaveBeenCalled();
    expect(samples).toEqual([]);
    releaseVersion(Response.json({ version: 'v1.76.0' }));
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

  it('refreshes mounts with one RC call while an older inventory scan is pending', async () => {
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    let releaseDump!: (response: Response) => void;
    let releaseMounts!: (response: Response) => void;
    let startDump!: () => void;
    const dumpPending = new Promise<Response>((resolve) => { releaseDump = resolve; });
    const mountsPending = new Promise<Response>((resolve) => { releaseMounts = resolve; });
    const dumpStarted = new Promise<void>((resolve) => { startDump = resolve; });
    const added = { mountPoints: [{ Fs: 'drive:', MountPoint: '/mnt/drive' }] };
    let inventoryMount = true;
    fetch.mockImplementation((url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/dump': startDump(); return dumpPending;
        case '/mount/listmounts':
          if (!inventoryMount) return Promise.resolve(Response.json(added));
          inventoryMount = false;
          return mountsPending;
        default: return fallback(url, init);
      }
    });
    const scan = daemon.refreshInventory();
    await dumpStarted;
    fetch.mockClear();

    await daemon.refreshMounts();
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/mount/listmounts']);
    expect(daemon.current().mounts.map(({ mountPoint }) => mountPoint)).toEqual(['/mnt/drive']);
    releaseMounts(Response.json({ mountPoints: [] }));
    releaseDump(Response.json({ drive: { type: 'drive' } }));
    await scan;
    expect(daemon.current().mounts.map(({ mountPoint }) => mountPoint)).toEqual(['/mnt/drive']);
  });

  it('clears a mount error independently of a remote inventory error', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    fetch.mockImplementation((url, init) => {
      if (String(url).endsWith('/config/dump')) return Promise.resolve(Response.json({ drive: { type: [] } }));
      if (String(url).endsWith('/mount/listmounts')) return Promise.resolve(Response.json({ mountPoints: [null] }));
      return fallback(url, init);
    });
    await daemon.refreshInventory();
    expect(daemon.current().dataError).toContain('config/dump');
    expect(daemon.current().dataError).toContain('mount/listmounts');

    fetch.mockImplementation(fallback);
    await daemon.refreshMounts();
    expect(daemon.current().dataError).toBe('rclone config/dump returned an invalid response.');
  });

  it('retains inventory and telemetry errors until their own refresh succeeds', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const failures = new Map<string, unknown>([
      ['/config/dump', { drive: { type: [] } }],
      ['/core/stats', { bytes: 0 }],
    ]);
    fetch.mockImplementation((url, init) => {
      const method = new URL(String(url)).pathname;
      return failures.has(method) ? Promise.resolve(Response.json(failures.get(method))) : fallback(url, init);
    });

    await daemon.refresh();
    expect(daemon.current().dataError).toContain('config/dump');
    expect(daemon.current().dataError).toContain('core/stats');
    failures.delete('/config/dump');
    await daemon.refreshInventory();
    expect(daemon.current().dataError).toBe('rclone core/stats returned an invalid response.');
    failures.set('/config/dump', { drive: { type: [] } });
    failures.delete('/core/stats');
    await daemon.refresh();
    expect(daemon.current().dataError).toBe('rclone config/dump returned an invalid response.');
    failures.clear();
    await daemon.refreshInventory();
    expect(daemon.current().dataError).toBeNull();
  });

  it('preserves bandwidth fields during telemetry polls and discards a pre-mutation bandwidth read', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const old = { rate: 'off', bytesPerSecondTx: -1, bytesPerSecondRx: -1 };
    const updated = { rate: '1Mi:off', bytesPerSecondTx: 1024 ** 2, bytesPerSecondRx: -1 };
    let releaseRead!: (response: Response) => void;
    let startedRead!: () => void;
    const started = new Promise<void>((resolve) => { startedRead = resolve; });
    const pendingRead = new Promise<Response>((resolve) => { releaseRead = resolve; });
    fetch.mockImplementation((url, init) => {
      if (new URL(String(url)).pathname !== '/core/bwlimit') return fallback(url, init);
      if (JSON.parse(String(init?.body)).rate === updated.rate) return Promise.resolve(Response.json(updated));
      startedRead();
      return pendingRead;
    });
    const scan = daemon.refreshInventory();
    await started;
    fetch.mockClear();

    await expect(daemon.bandwidthLimit(updated.rate)).resolves.toBe(updated.rate);
    await daemon.refreshTelemetry();
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/core/bwlimit', '/core/stats']);
    const expected = { bwLimit: updated.rate, bwLimitTx: updated.bytesPerSecondTx, bwLimitRx: updated.bytesPerSecondRx };
    expect(daemon.current().stats).toMatchObject(expected);

    releaseRead(Response.json(old));
    await scan;
    expect(daemon.current().stats).toMatchObject(expected);
  });

  it('refreshes stats after a reset without reusing an in-flight stats response', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const stats = await (await fallback('http://localhost:4321/core/stats')).json() as Record<string, unknown>;
    let releaseOld!: (response: Response) => void;
    const oldResponse = new Promise<Response>((resolve) => { releaseOld = resolve; });
    fetch.mockImplementationOnce(() => oldResponse);
    const oldPoll = daemon.refreshTelemetry();
    fetch.mockClear();

    await daemon.resetStats();
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/core/stats-reset', '/core/stats']);
    releaseOld(Response.json({ ...stats, bytes: 1024 }));
    await oldPoll;
    expect(daemon.current().stats?.bytes).toBe(0);
  });

  it('preserves remotes and mounts when only the telemetry request cannot reach rclone', async () => {
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    fetch.mockImplementation((url, init) => String(url).endsWith('/mount/listmounts')
      ? Promise.resolve(Response.json({ mountPoints: [{ Fs: 'drive:', MountPoint: '/mnt/drive' }] }))
      : fallback(url, init));
    const daemon = attachedDaemon();
    await daemon.start();
    expect(daemon.current().remotes).toHaveLength(1);
    expect(daemon.current().mounts).toHaveLength(1);
    const { remotes, mounts, stats } = daemon.current();
    fetch.mockClear();
    fetch.mockRejectedValueOnce(new Error('Dropped connection'));

    await daemon.refreshTelemetry();

    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/core/stats', '/core/version']);
    expect(daemon.current()).toMatchObject({
      daemon: { state: 'running' }, remotes, mounts, stats, dataError: 'Could not reach rclone for core/stats.',
    });
    await daemon.refreshTelemetry();
    expect(daemon.current().dataError).toBeNull();
  });

  it('disconnects when telemetry and the version probe fail and reconnects on the next tick', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetch = fixture();
    const daemon = attachedDaemon();
    await daemon.start();
    const { samples, stop } = recordPolling(daemon);
    fetch.mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(new Error('Offline'));

    await vi.advanceTimersByTimeAsync(2 * TELEMETRY_POLL_INTERVAL_MS);
    stop();
    expect(samples.map(({ snapshot }) => snapshot.daemon.state)).toEqual(['error', 'running']);
    expect(samples[0]?.snapshot).toMatchObject({ stats: null, mounts: [], remotes: [] });
    expect(samples[1]?.snapshot).toMatchObject({ stats: { bwLimit: 'off' }, remotes: [{ name: 'drive' }] });
  });

  it('keeps an external edit when an older telemetry health probe fails', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const initialRevision = daemon.current().remoteRevision;
    let markProbeStarted!: (url: URL) => void;
    let rejectProbe!: (error: Error) => void;
    const probeStarted = new Promise<URL>((resolve) => { markProbeStarted = resolve; });
    const probe = new Promise<Response>((_, reject) => { rejectProbe = reject; });
    fetch.mockRejectedValueOnce(new Error('Dropped stats connection')).mockImplementationOnce((url) => {
      markProbeStarted(new URL(String(url)));
      return probe;
    });
    const telemetry = daemon.refreshTelemetry();
    expect((await probeStarted).pathname).toBe('/core/version');

    const send = vi.fn<(snapshot: AppSnapshot) => void>();
    const publisher = createSnapshotPublisher(daemon.current, send);
    publisher.publish();
    send.mockClear();
    fetch.mockImplementation((url, init) => String(url).endsWith('/config/dump')
      ? Promise.resolve(Response.json({ drive: { type: 'memory' } }))
      : fallback(url, init));
    expect(await daemon.refreshInventory()).toBe(true);
    const updated = publisher.publishIfChanged();
    expect(send).toHaveBeenCalledExactlyOnceWith(updated);
    expect(updated).toMatchObject({
      daemon: { state: 'running' }, remotes: [{ name: 'drive', type: 'memory' }],
      remoteRevision: initialRevision + 1, dataError: null,
    });
    rejectProbe(new Error('Dropped probe connection'));
    await telemetry;
    expect(daemon.current()).toBe(updated);
  });

  it('keeps the daemon running when an inventory response succeeds during a telemetry probe', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const initial = daemon.current();
    let markDumpStarted!: () => void;
    let resolveDump!: (response: Response) => void;
    let resolvePid!: (response: Response) => void;
    let markProbeStarted!: (method: string) => void;
    let rejectProbe!: (error: Error) => void;
    const dumpStarted = new Promise<void>((resolve) => { markDumpStarted = resolve; });
    const dump = new Promise<Response>((resolve) => { resolveDump = resolve; });
    const pid = new Promise<Response>((resolve) => { resolvePid = resolve; });
    const probeStarted = new Promise<string>((resolve) => { markProbeStarted = resolve; });
    const probe = new Promise<Response>((_, reject) => { rejectProbe = reject; });
    fetch.mockImplementation((url, init) => {
      if (String(url).endsWith('/core/pid')) return pid;
      if (!String(url).endsWith('/config/dump')) return fallback(url, init);
      markDumpStarted();
      return dump;
    });

    const inventory = daemon.refreshInventory();
    await dumpStarted;
    // Settle the other inventory responses before the probe starts.
    await new Promise<void>((resolve) => setImmediate(resolve));
    fetch.mockRejectedValueOnce(new Error('Dropped stats connection')).mockImplementationOnce((url) => {
      markProbeStarted(new URL(String(url)).pathname);
      return probe;
    });
    const telemetry = daemon.refreshTelemetry();
    expect(await probeStarted).toBe('/core/version');

    resolveDump(Response.json({ drive: { type: 'memory' } }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    rejectProbe(new Error('Dropped probe connection'));
    await telemetry;
    const pendingInventory = daemon.current();

    resolvePid(await fallback('http://localhost:4321/core/pid'));
    const inventoryChanged = await inventory;
    expect(pendingInventory).toBe(initial);
    expect(inventoryChanged).toBe(true);
    expect(daemon.current()).toMatchObject({
      daemon: { state: 'running' }, remotes: [{ name: 'drive', type: 'memory' }],
      remoteRevision: initial.remoteRevision + 1,
    });
  });

  it.each(['cli', 'settings'])('attaches using %s, reconnects, and never quits an external daemon', async (source) => {
    if (source === 'cli') {
      mocks.argument.mockImplementation((name) => name === '--rclone-endpoint' ? 'http://localhost:4321' : 'app:auth');
      mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:1234' } }));
    } else mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const fetch = fixture(undefined, 'windows');
    const daemon = openDaemon();
    await daemon.start();
    expect(daemon.current().daemon).toMatchObject({ mode: 'attached', state: 'running', attached: true, endpoint: 'http://localhost:4321/', hostPlatform: 'win32', mountTypes: ['cmount', 'nfsmount'] });
    await daemon.refresh();
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/mount/types'))).toHaveLength(1);
    await daemon.restart();
    await daemon.stop();
    expect(daemon.current().daemon).toMatchObject({ state: 'stopped', attached: false, pid: null, hostPlatform: null, mountTypes: null });
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.localVersion).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([url]) => /quit|unmount/.test(String(url)))).toBe(false);
  });

  it('clears an attached host platform when its connection fails and detects the next host', async () => {
    mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const daemon = openDaemon();
    fixture(undefined, 'windows');
    await daemon.start();
    expect(daemon.current().daemon.hostPlatform).toBe('win32');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    await daemon.refresh();
    expect(daemon.current().daemon.hostPlatform).toBeNull();
    fixture(undefined, 'linux');
    await daemon.restart();
    expect(daemon.current().daemon.hostPlatform).toBe('linux');
  });

  it('changes remote revision for a config-only edit without exposing the edited value', async () => {
    mocks.argument.mockImplementation((name) => name === '--rclone-endpoint' ? 'http://localhost:4321' : undefined);
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    let dump = { drive: { type: 'drive', token: crypto.randomUUID() } };
    fetch.mockImplementation((url, init) => new URL(String(url)).pathname === '/config/dump'
      ? Promise.resolve(Response.json(dump)) : fallback(url, init));
    const daemon = openDaemon();
    await daemon.start();
    const initial = daemon.current();
    await daemon.refresh();
    expect(daemon.current().remoteRevision).toBe(initial.remoteRevision);

    dump = { drive: { type: 'drive', token: crypto.randomUUID() } };
    await daemon.refresh();
    expect(daemon.current().remoteRevision).toBeGreaterThan(initial.remoteRevision);
    expect(daemon.current().remotes).toEqual(initial.remotes);
    expect(JSON.stringify(daemon.current())).not.toContain(dump.drive.token);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/fscache/clear');
    await daemon.stop();
  });

  it('clears the managed FS cache for config changes and retries a failed clear', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const fallback = fetch.getMockImplementation()!;
    const clear = vi.fn(() => Response.json({}));
    let scope = 'drive';
    const token = { access_token: crypto.randomUUID(), expiry: '2026-01-01T00:00:00Z', refresh_token: crypto.randomUUID() };
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/dump': return Response.json({ drive: { type: 'drive', scope, token: JSON.stringify(token) } });
        case '/fscache/clear': return clear();
        default: return fallback(url, init);
      }
    });
    const daemon = openDaemon();
    await daemon.start();
    const { remoteRevision } = daemon.current();

    Object.assign(token, { access_token: crypto.randomUUID(), expiry: '2026-01-02T00:00:00Z' });
    await daemon.refreshInventory();
    expect(clear).not.toHaveBeenCalled();
    expect(daemon.current().remoteRevision).toBe(remoteRevision);

    scope = 'drive.readonly';
    await daemon.refreshInventory();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(daemon.current().remoteRevision).toBe(remoteRevision + 1);

    token.refresh_token = crypto.randomUUID();
    clear.mockReturnValueOnce(Response.json({}, { status: 500 }));
    await daemon.refreshInventory();
    expect(clear).toHaveBeenCalledTimes(2);
    expect(daemon.current().remoteRevision).toBe(remoteRevision + 1);
    await daemon.refreshInventory();
    expect(clear).toHaveBeenCalledTimes(3);
    expect(daemon.current().remoteRevision).toBe(remoteRevision + 2);
    await daemon.stop();
  });

  it('ignores remote inventory scans begun before a config write', async () => {
    mocks.argument.mockImplementation((name) => name === '--rclone-endpoint' ? 'http://localhost:4321' : undefined);
    const fetch = fixture();
    const daemon = openDaemon();
    await daemon.start();
    const fallback = fetch.getMockImplementation()!;
    let releaseOld!: (value: Response) => void;
    let releaseNew!: (value: Response) => void;
    let started!: () => void;
    let startedNew!: () => void;
    const oldStarted = new Promise<void>((resolve) => { started = resolve; });
    const newStarted = new Promise<void>((resolve) => { startedNew = resolve; });
    const oldDump = new Promise<Response>((resolve) => { releaseOld = resolve; });
    const newDump = new Promise<Response>((resolve) => { releaseNew = resolve; });
    let delayOldDump = true;
    fetch.mockImplementation((url, init) => {
      if (new URL(String(url)).pathname !== '/config/dump') return fallback(url, init);
      if (!delayOldDump) {
        startedNew();
        return newDump;
      }
      started();
      return oldDump;
    });

    const initial = daemon.current();
    let oldSettled = false;
    const old = daemon.refresh().then((value) => { oldSettled = true; return value; });
    await oldStarted;
    delayOldDump = false;
    daemon.invalidateRemoteInventory();
    const replacement = daemon.refreshInventory();
    await newStarted;
    releaseOld(Response.json({ drive: { type: 'drive' } }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(oldSettled).toBe(false);
    expect(daemon.current().remotes).toBe(initial.remotes);
    expect(daemon.current().remoteRevision).toBe(initial.remoteRevision);

    releaseNew(Response.json({ drive: { type: 'memory' } }));
    await replacement;
    expect(await old).toBe(daemon.current());
    expect(daemon.current().remotes[0]?.type).toBe('memory');
    expect(daemon.current().remoteRevision).toBe(initial.remoteRevision + 1);
    await daemon.stop();
  });

  it.each([
    [false, 'A remote with that name already exists.'],
    [true, 'rclone config/dump returned HTTP 500.'],
  ])('keeps inventory after rejected create setup with failed config read=%s', async (readFails, message) => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const initial = daemon.current();
    let dumps = 0;
    fetch.mockClear();
    fetch.mockImplementation((url, init) => String(url).endsWith('/config/dump') && (++dumps > 1 || readFails)
      ? Promise.resolve(Response.json({}, { status: 500 }))
      : fallback(url, init));
    const invalidate = vi.spyOn(daemon, 'invalidateRemoteInventory');
    const refreshInventory = vi.spyOn(daemon, 'refreshInventory');
    const { invoke, send } = registerDaemonIpc(daemon);

    await expect(invoke(INVOKE.createRemote, { name: 'drive', type: 'drive', parameters: {} }))
      .rejects.toThrow(message);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/config/listremotes', '/config/dump']);
    expect(invalidate).not.toHaveBeenCalled();
    expect(refreshInventory).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(daemon.current()).toBe(initial);
  });

  it.each([
    ['HTTP', false, 'rclone config/delete returned HTTP 500.'],
    ['transport', false, 'Could not reach rclone for config/delete.'],
    ['invalid response', false, 'rclone config/delete returned invalid JSON data.'],
    ['HTTP', true, 'rclone config/delete returned HTTP 500.'],
  ])('preserves a dispatched %s write error with reconciliation failure=%s', async (kind, refreshFails, message) => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    let deleted = false;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/delete':
          deleted = true;
          if (kind === 'transport') throw new Error('Lost response');
          if (kind === 'invalid response') return Response.json(null);
          return Response.json({}, { status: 500 });
        case '/config/listremotes': if (deleted) return Response.json({ remotes: [] }); break;
        case '/config/dump': if (deleted) return Response.json({}); break;
      }
      return fallback(url, init);
    });
    const call = vi.spyOn(daemon.client(), 'call');
    const invalidate = vi.spyOn(daemon, 'invalidateRemoteInventory');
    const refreshInventory = vi.spyOn(daemon, 'refreshInventory');
    if (refreshFails) refreshInventory.mockRejectedValueOnce(new Error('Inventory refresh failed'));
    const { invoke, send } = registerDaemonIpc(daemon);

    const result = invoke(INVOKE.deleteRemote, 'drive');
    await expect(result).rejects.toThrow(message);
    const writeError: unknown = await call.mock.results[0]!.value.catch((error: unknown) => error);
    await expect(result).rejects.toBe(writeError);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(refreshInventory).toHaveBeenCalledTimes(1);
    if (!refreshFails) {
      expect(daemon.current().remotes).toEqual([]);
      expect(send).toHaveBeenCalledExactlyOnceWith(daemon.current());
    }
  });

  it('does not send CLI credentials to a settings-only endpoint', async () => {
    mocks.argument.mockImplementation((name) => name === '--rclone-auth' ? `review:${crypto.randomUUID()}` : undefined);
    mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const fetch = fixture();
    const daemon = openDaemon();
    await expect(daemon.start()).rejects.toThrow('require an explicit --rclone-endpoint');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('passes credentials via environment, publishes safe logs, and unmounts before quitting', async () => {
    const child = new FakeChild();
    const rcloneConfigSecret = crypto.randomUUID();
    mocks.password.mockReturnValue(rcloneConfigSecret);
    await writeFile(join(directory, 'rclone.conf'), 'RCLONE_ENCRYPT_V0:\n');
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const log = vi.fn();
    const ready = vi.fn();
    const daemon = openDaemon({ log, ready });
    await daemon.start();
    const configPath = join(directory, 'rclone.conf');
    expect(JSON.parse(await readFile(`${configPath}.ludyrudy.lock`, 'utf8'))).toMatchObject({ owner: 'daemon', childPid: child.pid });
    await expect(openDaemon().start()).rejects.toThrow('Another LudyRudy process');
    expect(() => acquireConfigLease(configPath, 'encryption')).toThrow('Another LudyRudy process');
    expect(daemon.current().daemon).toMatchObject({ mode: 'managed', state: 'running', attached: false, pid: 12 });
    expect(ready).toHaveBeenCalledTimes(1);
    const [binary, args, { env }] = mocks.spawn.mock.lastCall!;
    expect(binary).toBe('/bundled/rclone');
    expect(args).toEqual([
      'rcd', '--rc-addr', expect.stringMatching(/^127\.0\.0\.1:[1-9]\d+$/), '--config', join(directory, 'rclone.conf'),
      '--cache-dir', join(directory, 'cache'), '--use-json-log', '--log-level', 'INFO', '--ask-password=false', '--rc-no-auth=false',
      '--fs-cache-expire-duration', '2h',
    ]);
    expect(env).toMatchObject({
      RCLONE_RC_USER: expect.stringMatching(/^[0-9a-f]{64}$/),
      RCLONE_RC_PASS: expect.stringMatching(/^[0-9a-f]{64}$/),
      RCLONE_CONFIG_PASS: rcloneConfigSecret,
    });
    for (const secret of [env.RCLONE_RC_USER, env.RCLONE_RC_PASS, rcloneConfigSecret]) expect(args.join(' ')).not.toContain(secret);
    const auth = new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization');
    expect(auth).toBe(`Basic ${Buffer.from(`${env.RCLONE_RC_USER}:${env.RCLONE_RC_PASS}`).toString('base64')}`);
    child.stdout.write('garbage\n{"level":"warning","msg":"Serving remote');
    child.stdout.write(' control on loopback","time":"2026-01-01T00:00:00Z"}\n');
    child.stderr.write(JSON.stringify({ level: 'error', msg: rcloneConfigSecret, token: env.RCLONE_RC_PASS }) + '\n');
    expect(log.mock.calls.at(-2)?.[0]).toEqual({
      source: 'rclone', level: 'warn', ts: '2026-01-01T00:00:00.000Z', message: 'Listening for remote control requests.',
    });
    expect(JSON.stringify(daemon.current().logs)).not.toContain(rcloneConfigSecret);
    await daemon.stop();
    expect(fetch.mock.calls.slice(-2).map(([url]) => new URL(String(url)).pathname)).toEqual(['/mount/unmountall', '/core/quit']);
    expect(child.kill).not.toHaveBeenCalled();
    expect(daemon.current().daemon.state).toBe('stopped');
    acquireConfigLease(configPath, 'encryption').release();
  });

  it('runs startup hooks once per managed process across RC reconnects', async () => {
    const first = new FakeChild();
    const second = new FakeChild();
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    let child = first;
    const fetch = fixture(() => child.close());
    const ready = vi.fn();
    const daemon = openDaemon({ ready });
    await daemon.start();
    fetch.mockRejectedValueOnce(new Error('Temporary connection failure'));
    await daemon.refresh();
    expect(daemon.current().daemon.state).toBe('error');
    await daemon.refresh();
    expect(daemon.current().daemon.state).toBe('running');
    expect(ready).toHaveBeenCalledTimes(1);
    expect(daemon.current().logs[0]?.message).toBe('Reconnected to managed rclone.');

    await daemon.stop();
    child = second;
    await daemon.start();
    expect(ready).toHaveBeenCalledTimes(2);
    await daemon.stop();
  });

  it('leaves the running child alone if a queued stop precondition fails', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const daemon = openDaemon();
    const start = daemon.start();
    const action = vi.fn(async () => undefined);
    const transition = daemon.whileStopped(action, (running) => {
      if (running) throw new Error('Invalid pending operation');
    });
    await start;
    await expect(transition).rejects.toThrow('Invalid pending operation');
    expect(daemon.current().daemon.state).toBe('running');
    expect(action).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([url]) => /quit|unmount/.test(String(url)))).toBe(false);
    await daemon.stop();
  });

  it('falls back to SIGTERM when graceful quit does not exit', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture();
    const daemon = openDaemon();
    await daemon.start();
    vi.mocked(delay).mockResolvedValueOnce(undefined);
    await daemon.stop();
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  });

  it.each(['EPERM', 'EACCES', 'EBUSY'])('stops and starts again after %s on lock release', async (code) => {
    const first = new FakeChild();
    const second = new FakeChild();
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    fixture(() => first.close());
    const daemon = openDaemon();
    await daemon.start();
    const lockPath = `${daemon.current().daemon.configPath}.ludyrudy.lock`;
    const filesystemCall = code === 'EPERM' ? rmSync : readFileSync;
    vi.mocked(filesystemCall).mockImplementationOnce(() => {
      throw Object.assign(new Error('The lock file is held open.'), { code });
    });

    await expect(daemon.stop()).resolves.toBeUndefined();
    expect(first.kill).not.toHaveBeenCalled();
    expect(filesystemCall).toHaveBeenLastCalledWith(lockPath, code === 'EPERM' ? { force: true } : 'utf8');
    if (code !== 'EPERM') expect(rmSync).not.toHaveBeenCalledWith(lockPath, { force: true });
    await daemon.start();
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(daemon.current().daemon.state).toBe('running');
    fixture(() => second.close());
    await daemon.stop();
  });

  it.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')('contends for one lease across filesystem aliases', async () => {
    const aliasDirectory = await mkdtemp(join(tmpdir(), 'ludyrudy-config-alias-'));
    const name = 'long-rclone-config-file.conf';
    const configPath = join(aliasDirectory, name);
    try {
      await writeFile(configPath, '');
      const aliases: string[] = [];
      if (process.platform === 'win32') {
        const { execFileSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        const shortPath = execFileSync('cmd.exe', ['/d', '/u', '/c', `for %I in (${name}) do @echo %~sI`], {
          cwd: aliasDirectory, encoding: 'utf16le',
        }).trim();
        if (basename(shortPath).toLowerCase() !== name) aliases.push(shortPath);
      }
      const caseAlias = join(aliasDirectory, name.toUpperCase());
      if (statSync(caseAlias, { throwIfNoEntry: false })) aliases.push(caseAlias);

      const lease = acquireConfigLease(configPath, 'daemon');
      for (const alias of aliases) {
        expect(resolveCanonicalConfigPath(alias)).toBe(lease.configPath);
        expect(() => acquireConfigLease(alias, 'encryption')).toThrow('Another LudyRudy process');
      }
    } finally {
      await rm(aliasDirectory, { recursive: true, force: true });
    }
  });

  it('publishes a complete lease even with a crash-left temp file', async () => {
    const configPath = join(directory, 'rclone.conf');
    await writeFile(`${configPath}.ludyrudy.lock.${crypto.randomUUID()}.tmp`, '');
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(linkSync).mockImplementationOnce((temp, lockPath) => {
      expect(statSync(lockPath, { throwIfNoEntry: false })).toBeUndefined();
      fs.linkSync(temp, lockPath);
      expect(JSON.parse(readFileSync(lockPath, 'utf8'))).toMatchObject({
        token: expect.any(String), pid: process.pid, childPid: null, owner: 'daemon',
      });
    });
    acquireConfigLease(configPath, 'daemon').release();
    expect(linkSync).toHaveBeenCalledOnce();
    expect(rmSync).toHaveBeenCalledWith(vi.mocked(linkSync).mock.calls[0]?.[0], { force: true });
  });

  it.each([
    'local owner', 'foreign machine', 'unknown machine', 'foreign PID namespace', 'foreign reclaim intent',
    ...(process.platform === 'linux' || process.platform === 'darwin' ? ['prior boot'] : []),
  ])('applies reclaim rules to a lease with a %s', async (entry) => {
    const configPath = join(directory, 'rclone.conf');
    const lockPath = `${configPath}.ludyrudy.lock`;
    acquireConfigLease(configPath, 'daemon');
    const record = { ...JSON.parse(await readFile(lockPath, 'utf8')) as { machine: string; boot: string | null; pidNamespace: string }, pid: 999_999, childPid: process.pid };
    await writeFile(lockPath, JSON.stringify(record));
    expect(() => acquireConfigLease(configPath, 'encryption')).toThrow('Another LudyRudy process');
    const foreign = '0000000000999999';
    const priorBoot = entry === 'prior boot';
    const machine = entry === 'foreign machine' ? foreign : entry === 'unknown machine' ? null : record.machine;
    const boot = priorBoot ? foreign : record.boot;
    const pidNamespace = entry === 'foreign PID namespace' || priorBoot ? foreign : record.pidNamespace;
    const pid = priorBoot ? process.pid : record.pid;
    await writeFile(lockPath, JSON.stringify({ ...record, machine, boot, pidNamespace, pid, childPid: priorBoot ? process.pid : null }));
    if (entry === 'foreign reclaim intent' || priorBoot) {
      await mkdir(`${lockPath}.reclaim`);
      await writeFile(join(`${lockPath}.reclaim`, `${priorBoot ? machine : foreign}-${boot ?? 'none'}-${pidNamespace}-${pid}-${crypto.randomUUID()}`), '');
    }
    if (entry !== 'local owner' && !priorBoot) return expect(() => acquireConfigLease(configPath, 'encryption')).toThrow('Another LudyRudy process');
    acquireConfigLease(configPath, 'encryption').release();
    expect(statSync(`${lockPath}.reclaim`, { throwIfNoEntry: false })).toBeUndefined();
  });

  it('preserves the action conflict when a competing lease prevents restart', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture(() => child.close());
    const daemon = openDaemon();
    await daemon.start();
    const conflict = new Error('The rclone config changed during encryption setup. Try again.');
    await expect(daemon.whileStopped(async () => {
      acquireConfigLease(join(directory, 'rclone.conf'), 'encryption');
      throw conflict;
    })).rejects.toBe(conflict);
    expect(daemon.current().daemon.error).toContain('Another LudyRudy process');
  });

  it('publishes crashes and can start a fresh process with new credentials', async () => {
    const first = new FakeChild();
    const second = new FakeChild();
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    fixture(() => second.close());
    const crashed = vi.fn();
    const daemon = openDaemon({ crashed });
    await daemon.start();
    first.close();
    expect(daemon.current()).toMatchObject({ daemon: { state: 'error', pid: null }, remotes: [] });
    expect(crashed).toHaveBeenCalledTimes(1);
    await daemon.start();
    expect(mocks.spawn.mock.calls[0]?.[2].env.RCLONE_RC_PASS).not.toBe(mocks.spawn.mock.calls[1]?.[2].env.RCLONE_RC_PASS);
    expect(daemon.current().daemon.state).toBe('running');
    await daemon.stop();
    expect(crashed).toHaveBeenCalledTimes(1);
  });

  it('retains only the most recent parsed log entries', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture(() => child.close());
    const daemon = openDaemon();
    await daemon.start();
    for (let index = 0; index < 210; index++) child.stdout.write('{"level":"notice","msg":"a log"}\n');
    expect(daemon.current().logs).toHaveLength(200);
    expect(daemon.current().logs.every((line) => line.source === 'rclone')).toBe(true);
    await daemon.stop();
  });
});
