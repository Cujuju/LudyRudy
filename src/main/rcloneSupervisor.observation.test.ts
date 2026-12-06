import { attachedDaemon, fixture, recordPolling } from './rcloneSupervisorTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { type AppSnapshot } from '@shared/ipc';
import { createSnapshotPublisher, TELEMETRY_POLL_INTERVAL_MS } from './rcloneSupervisor';

describe('RcloneSupervisor', () => {
  it('refreshes mounts with one mount read while an older inventory scan is pending', async () => {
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
    const identityReads = ['/job/list', '/config/paths'];
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname).filter((path) => !identityReads.includes(path)))
      .toEqual(['/mount/listmounts']);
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
    expect(daemon.current().stale).toEqual({
      remotes: 'rclone config/dump returned an invalid response.',
      mounts: 'rclone mount/listmounts returned an invalid response.',
    });

    fetch.mockImplementation(fallback);
    await daemon.refreshMounts();
    expect(daemon.current().stale).toEqual({ remotes: 'rclone config/dump returned an invalid response.' });
  });

  it('marks only remotes stale and publishes fresh mounts when only config/dump fails', async () => {
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    fetch.mockImplementation((url, init) => {
      if (String(url).endsWith('/config/dump')) return Promise.resolve(Response.json({ drive: { type: [] } }));
      if (String(url).endsWith('/mount/listmounts')) {
        return Promise.resolve(Response.json({ mountPoints: [{ Fs: 'drive:', MountPoint: '/mnt/drive' }] }));
      }
      return fallback(url, init);
    });

    await daemon.refresh();
    expect(daemon.current().stale).toEqual({ remotes: 'rclone config/dump returned an invalid response.' });
    expect(daemon.current().mounts.map(({ mountPoint }) => mountPoint)).toEqual(['/mnt/drive']);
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
    expect(daemon.current().stale).toEqual({
      remotes: 'rclone config/dump returned an invalid response.',
      stats: 'rclone core/stats returned an invalid response.',
    });
    failures.delete('/config/dump');
    await daemon.refreshInventory();
    expect(daemon.current().stale).toEqual({ stats: 'rclone core/stats returned an invalid response.' });
    failures.set('/config/dump', { drive: { type: [] } });
    failures.delete('/core/stats');
    await daemon.refresh();
    expect(daemon.current().stale).toEqual({ remotes: 'rclone config/dump returned an invalid response.' });
    failures.clear();
    await daemon.refreshInventory();
    expect(daemon.current().stale).toEqual({});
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
      daemon: { state: 'running' }, remotes, mounts, stats, stale: { stats: 'Could not reach rclone for core/stats.' },
    });
    await daemon.refreshTelemetry();
    expect(daemon.current().stale).toEqual({});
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
      remoteRevision: initialRevision + 1, stale: {},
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
});
