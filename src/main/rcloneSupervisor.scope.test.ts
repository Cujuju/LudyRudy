import { FakeChild, attachedDaemon, directory, fixture, mocks, registerDaemonIpc } from './rcloneSupervisorTestFixture';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { INVOKE } from '@shared/ipc';
import { normalizeSettings } from '@shared/settings';
import { openJobManager } from './jobManager';
import { openMountManager } from './mountManager';
import { configIdentity, openDaemon, type ManagedReady } from './rcloneSupervisor';

describe('RcloneSupervisor daemon scope', () => {
  it('derives configId from the managed lease or the attached endpoint and reported path', () => {
    const endpoint = 'http://localhost:4321/';
    expect(configIdentity('managed', '/leased/rclone.conf', endpoint, '/leased/rclone.conf')).toBe('managed:/leased/rclone.conf');
    expect(configIdentity('attached', null, endpoint, '/reported/rclone.conf')).toBe('attached:["http://localhost:4321/","/reported/rclone.conf"]');
    expect(configIdentity('attached', null, endpoint, null)).toBeNull();
  });

  it.each([
    ['unbound', 'Bind this'],
    ['foreign', 'belongs to a different rclone configuration'],
    ['replacement', 'The rclone daemon changed'],
  ])('refuses mount, auto-mount and sync writes for %s profiles', async (scenario, message) => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const fallback = fetch.getMockImplementation()!;
      const ready = vi.fn<(event: ManagedReady) => void>();
      const daemon = openDaemon({ ready });
    await daemon.start();
    try {
      const { configId: current } = daemon.current().daemon;
      expect(current).toMatch(/^managed:/);
      const configId = scenario === 'unbound' ? null : scenario === 'foreign' ? 'managed:another-config' : current;
      const { mounts, jobs } = normalizeSettings({
        mounts: [{ id: 'mount', name: 'Mount', configId, remote: 'drive', mountPoint: join(directory, 'mount'), autoMount: true }],
        jobs: [{ id: 'job', configId, source: 'drive:photos', destination: 'drive:backup', enabled: true }],
      });
      let sessionId = 'fixture-session';
      fetch.mockImplementation(async (url, init) => {
        switch (new URL(String(url)).pathname) {
          case '/job/list': return Response.json({ jobids: [], executeId: sessionId });
          case '/config/paths':
            if (scenario === 'replacement') sessionId = crypto.randomUUID();
            return Response.json({ config: '/fixture/rclone.conf' });
          default: return fallback(url, init);
        }
      });
      const context = { ...daemon, platform: () => process.platform, notify: vi.fn() };
      const mountManager = openMountManager({
        ...context, profiles: () => mounts, save: vi.fn(), defaults: () => 'off',
        managed: () => true, mountBackendAvailable: () => true, reveal: vi.fn(),
      });
      const jobManager = openJobManager({
        ...context, jobs: () => jobs, save: vi.fn(), hasRemote: () => true, change: vi.fn(),
        store: { load: () => [], save: vi.fn() },
      });
      fetch.mockClear();
      await expect(mountManager.mountProfile('mount')).rejects.toThrow(message);
      await expect(jobManager.runJob('job')).rejects.toThrow(message);
      context.notify.mockClear();
      await mountManager.autoMount(ready.mock.calls[0]![0]);
      const verify = ['/job/list', '/config/paths', '/job/list'];
      expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname))
        .toEqual([...verify, ...verify, ...(scenario === 'unbound' ? [] : verify)]);
      if (scenario !== 'replacement') {
        expect(context.notify).not.toHaveBeenCalled();
        expect(daemon.current().logs.filter(({ message }) => message.startsWith('Skipped auto-mount')))
          .toEqual([expect.objectContaining({ level: 'info' })]);
      }
    } finally { await daemon.stop(); }
  });

  it('publishes configId and sessionId from a running refresh and clears them on disconnect and stop', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/paths': return Response.json({ config: '/fixture/rclone.conf' });
        case '/job/list': return Response.json({ jobids: [], executeId: 'next-session' });
        default: return fallback(url, init);
      }
    });
    expect(await daemon.refreshInventory()).toBe(true);
    expect(daemon.current().daemon).toMatchObject({
      state: 'running', configId: 'attached:["http://localhost:4321/","/fixture/rclone.conf"]', sessionId: 'next-session',
    });
    fetch.mockImplementationOnce(fallback).mockRejectedValueOnce(new Error('Offline'));
    await daemon.refreshInventory();
    expect(daemon.current().daemon).toMatchObject({ state: 'error', configId: null, sessionId: null });
    expect(await daemon.refreshInventory()).toBe(true);
    await daemon.stop();
    expect(daemon.current().daemon).toMatchObject({ state: 'stopped', configId: null, sessionId: null });
  });

  it.each(['session', 'configuration'])('rejects IPC writes after a %s change and binds with the live scope', async (changed) => {
    const fetch = fixture(undefined, 'linux');
    const daemon = attachedDaemon();
    await daemon.start();
    const { configId: previousConfig, sessionId: previousSession } = daemon.current().daemon;
    const stale = { sessionId: previousSession, configId: previousConfig };
    const configPath = changed === 'configuration' ? '/replacement/rclone.conf' : '/fixture/rclone.conf';
    const sessionId = changed === 'session' ? 'replacement' : previousSession;
    const configId = configIdentity('attached', null, daemon.current().daemon.endpoint, configPath);
    const scope = { sessionId, configId };
    const fallback = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/job/list': return Response.json({ jobids: [], executeId: sessionId });
        case '/config/paths': return Response.json({ config: configPath });
        default: return fallback(url, init);
      }
    });
    const settings = normalizeSettings({
      mounts: [{ id: 'mount', name: 'Mount', remote: 'drive', mountPoint: '/mnt/drive' }],
      jobs: [{ id: 'job', configId: 'foreign', source: 'drive:photos', destination: 'drive:backup' }],
    });
    const { invoke, mounts, saveMounts, saveJobs } = registerDaemonIpc(daemon, settings);
    const unmount = vi.spyOn(mounts, 'unmount');
    const forRemote = vi.spyOn(daemon, 'forRemote');
    const { id: _, ...draft } = settings.mounts[0]!;
    const rejected = 'The rclone daemon changed. Reopen this view and try again.';
    fetch.mockClear();
    const attempts = [
      [INVOKE.deleteFile, { parent: { remote: 'drive', path: 'photos' }, name: 'a' }], [INVOKE.unmount, 'mount'],
      [INVOKE.saveMountProfile, draft], [INVOKE.bindProfile, 'mount', 'mount'],
    ] as const;
    for (const [channel, ...args] of attempts) await expect(invoke(channel, stale, ...args)).rejects.toThrow(rejected);
    expect(forRemote).not.toHaveBeenCalled();
    expect(unmount).not.toHaveBeenCalled();
    expect(saveMounts).not.toHaveBeenCalled();
    expect(saveJobs).not.toHaveBeenCalled();
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname))
      .toEqual(attempts.flatMap(() => ['/job/list', '/config/paths', '/job/list']));

    await invoke(INVOKE.bindProfile, scope, 'mount', 'mount');
    await invoke(INVOKE.bindProfile, scope, 'job', 'job');
    expect(settings.mounts[0]?.configId).toBe(configId);
    expect(settings.jobs[0]?.configId).toBe(configId);
    await expect(invoke(INVOKE.saveMountProfile, scope, { ...draft, mountPoint: '/mnt/new' })).resolves.toMatchObject({ configId });
    await daemon.stop();
  });

  it('allows in-memory Browser writes and offline job edits while guarding new bindings', async () => {
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/paths': return Response.json({ config: '' });
        case '/operations/list': return Response.json({ list: [] });
        default: return fallback(url, init);
      }
    });
    const daemon = attachedDaemon();
    await daemon.start();
    const { sessionId, configId } = daemon.current().daemon;
    expect(configId).toBeNull();
    const settings = normalizeSettings({ jobs: [{ id: 'job', configId: 'saved', source: 'drive:a', destination: 'drive:b' }] });
    const { invoke, saveJobs } = registerDaemonIpc(daemon, settings);
    const { id, ...draft } = settings.jobs[0]!;
    const scope = { sessionId, configId };
    await expect(invoke(INVOKE.mkdir, scope, { remote: 'drive', path: '' }, 'folder')).resolves.toBeUndefined();
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/operations/mkdir'))).toBe(true);
    const noConfig = 'This rclone daemon has no saved configuration to bind to.';
    await expect(invoke(INVOKE.bindProfile, scope, 'job', id)).rejects.toThrow(noConfig);
    await expect(invoke(INVOKE.saveJob, scope, draft)).rejects.toThrow(noConfig);
    expect(saveJobs).not.toHaveBeenCalled();
    await daemon.stop();
    await expect(invoke(INVOKE.saveJob, null, { ...draft, id, name: 'Edited' })).resolves.toMatchObject({ id, configId: 'saved', name: 'Edited' });
    await expect(invoke(INVOKE.saveJob, null, draft)).rejects.toThrow('Reopen this view and try again.');
    expect(saveJobs).toHaveBeenCalledTimes(1);
  });

  it.each(['first job/list', 'second job/list', 'config/paths'])('publishes inventory with the last identity and association when %s fails', async (failed) => {
    vi.useFakeTimers({ toFake: ['setImmediate', 'clearImmediate'] });
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const previous = daemon.current().daemon;
    mocks.settings.mockReturnValue(normalizeSettings({
      daemon: { endpoint: 'http://localhost:4321' },
      mounts: [{ id: 'mount', name: 'Mount', configId: previous.configId, remote: 'next', mountPoint: '/mnt/next' }],
    }));
    let jobLists = 0;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/job/list':
          jobLists += 1;
          if (failed === `${['first', 'second'][jobLists - 1]} job/list`) throw new Error('Transient failure');
          // The surviving probe reports an unverified session.
          if (failed !== 'config/paths' && jobLists <= 2) return Response.json({ jobids: [], executeId: 'unverified' });
          break;
        case '/config/paths':
          if (failed === 'config/paths') throw new Error('Transient failure');
          return Response.json({ config: '/unverified/rclone.conf' });
        case '/config/listremotes': return Response.json({ remotes: ['next'] });
        case '/config/dump': return Response.json({ next: { type: 'drive' } });
        case '/mount/listmounts': return Response.json({ mountPoints: [{ Fs: 'next:', MountPoint: '/mnt/next' }] });
      }
      return fallback(url, init);
    });
    await daemon.refreshInventory();
    expect(daemon.current()).toMatchObject({
      remotes: [{ name: 'next' }], mounts: [{ mountPoint: '/mnt/next', profileId: 'mount' }],
      daemon: { state: 'running', sessionId: previous.sessionId, configId: previous.configId },
    });
    await vi.runOnlyPendingTimersAsync();
    // An incomplete bracket retries once; a failed config probe inside a complete bracket does not.
    expect(jobLists).toBe(failed === 'config/paths' ? 2 : 4);
  });

  it('defers the ready hook until a refresh verifies the session', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const fallback = fetch.getMockImplementation()!;
    let sessionAvailable = false;
    fetch.mockImplementation(async (url, init) => {
      if (!sessionAvailable && new URL(String(url)).pathname === '/job/list') throw new Error('Transient failure');
      return fallback(url, init);
    });
    const ready = vi.fn();
    const daemon = openDaemon({ ready });
    await daemon.start();
    try {
      expect(daemon.current().daemon).toMatchObject({ state: 'running', sessionId: null });
      expect(ready).not.toHaveBeenCalled();
      sessionAvailable = true;
      await daemon.refreshInventory();
      await daemon.refreshInventory();
      expect(daemon.current().daemon).toMatchObject({ state: 'running', sessionId: 'fixture-session' });
      expect(ready).toHaveBeenCalledTimes(1);
    } finally { await daemon.stop(); }
  });

  it.each(['mismatch'])('keeps the last coherent inventory on %s and retries a mismatch', async (scenario) => {
    vi.useFakeTimers({ toFake: ['setImmediate', 'clearImmediate'] });
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    const change = vi.fn();
    const daemon = attachedDaemon(change);
    await daemon.start();
    const previous = daemon.current();
    change.mockClear();
    let jobLists = 0;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/job/list':
          jobLists += 1;
          if (scenario === 'job/list' && jobLists === 2) throw new Error('Transient failure');
          if (scenario === 'mismatch' && jobLists > 1) return Response.json({ jobids: [], executeId: 'replacement' });
          break;
        case '/config/paths':
          if (scenario === 'config/paths') throw new Error('Transient failure');
          return Response.json({ config: '/next/rclone.conf' });
        case '/config/listremotes': return Response.json({ remotes: ['next'] });
        case '/config/dump': return Response.json({ next: { type: 'drive' } });
        case '/mount/listmounts': return Response.json({ mountPoints: [{ Fs: 'next:', MountPoint: '/mnt/next' }] });
      }
      return fallback(url, init);
    });
    await expect(daemon.refreshInventory()).resolves.toBe(false);
    expect(daemon.current()).toBe(previous);
    expect(change).not.toHaveBeenCalled();
    await vi.runOnlyPendingTimersAsync();
    if (scenario === 'mismatch') {
      expect(daemon.current()).toMatchObject({ daemon: { sessionId: 'replacement' }, remotes: [{ name: 'next' }], mounts: [{ mountPoint: '/mnt/next' }] });
      expect(change).toHaveBeenCalledTimes(1);
    }
  });

  it('drops inventory from a replaced daemon when the new session cannot read its config', async () => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    expect(daemon.current().remotes.map(({ name }) => name)).toEqual(['drive']);
    const revision = daemon.current().remoteRevision;
    let dumpFails = true;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/job/list': return Response.json({ jobids: [], executeId: 'replacement-session' });
        case '/config/dump': if (dumpFails) return new Response('', { status: 500 }); break;
      }
      return fallback(url, init);
    });
    await daemon.refreshInventory();
    expect(daemon.current()).toMatchObject({ remotes: [], mounts: [], daemon: { sessionId: 'replacement-session' } });
    expect(daemon.current().remoteRevision).toBeGreaterThan(revision);
    dumpFails = false;
    await daemon.refreshInventory();
    expect(daemon.current().remotes.map(({ name }) => name)).toEqual(['drive']);
  });

  it('skips a mount refresh whose live identity differs from the published one', async () => {
    const fetch = fixture(undefined, 'linux');
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/paths': return Response.json({ config: '/replacement/rclone.conf' });
        case '/job/list': return Response.json({ jobids: [], executeId: 'replacement-session' });
        case '/mount/listmounts': return Response.json({ mountPoints: [{ Fs: 'drive:', MountPoint: '/mnt/drive' }] });
        default: return fallback(url, init);
      }
    });
    await daemon.refreshMounts();
    expect(daemon.current().mounts).toEqual([]);
    await daemon.refreshInventory();
    expect(daemon.current().daemon.sessionId).toBe('replacement-session');
    expect(daemon.current().mounts.map(({ mountPoint }) => mountPoint)).toEqual(['/mnt/drive']);
  });
});
