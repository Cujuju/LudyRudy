import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, stat, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { MountProfile } from '@shared/types';
import { openMountManager, mountOptions, type AutoMountRetryPolicy } from './mountManager';
import { associateMounts } from './mountIdentity';
import { RcloneClient } from './rcloneClient';
import { configIdentity } from './rcloneIdentity';

const draft: MountProfile = {
  id: 'vault', configId: 'config', name: 'Vault', remote: 'vault', remotePath: 'subdir', mountPoint: resolve('out/test-mount'),
  autoMount: true, vfsCacheMode: 'writes', vfsCacheMaxSize: '2G', vfsCacheMaxAge: '12h', readOnly: true,
  extraFlags: ['-o', 'ro'], mountType: 'cmount',
};

function fixture(initial: MountProfile[], managed = false, platform: string | null = process.platform, backendAvailable = true,
  types = ['cmount'], policy?: AutoMountRetryPolicy) {
  const active = new Map<string, { Fs: string; MountPoint: string }>();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, opts) => {
    const args = JSON.parse(String(opts?.body));
    switch (new URL(String(input)).pathname) {
      case '/config/listremotes': return Response.json({ remotes: ['vault'] });
      case '/mount/listmounts': return Response.json({ mountPoints: [...active.values()] });
      case '/mount/types': return Response.json({ mountTypes: types });
      case '/mount/mount':
        active.set(args.mountPoint, { Fs: args.fs, MountPoint: args.mountPoint });
        return Response.json({ mountPoint: args.mountPoint });
      case '/mount/unmount': active.delete(args.mountPoint); return Response.json({});
      case '/mount/unmountall': active.clear(); return Response.json({});
      default: return Response.json({}, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  let profiles = initial;
  const notify = vi.fn();
  const reveal = vi.fn().mockResolvedValue('');
  const rc = new RcloneClient('http://localhost:5572');
  const client = vi.fn(() => rc);
  const verifyIdentity = vi.fn().mockResolvedValue({ configId: draft.configId, sessionId: 'session' });
  const mounts = openMountManager({
    verifyIdentity, logInfo: vi.fn(),
    client, profiles: () => profiles, save: (next) => { profiles = next; },
    managed: () => managed, platform: () => platform, mountBackendAvailable: () => backendAvailable,
    notify, reveal, defaults: () => 'full',
  }, policy);
  const controller = new AbortController();
  const ready = { client: rc, sessionId: 'session', signal: controller.signal };
  return { mounts, fetch, notify, reveal, active, rc, verifyIdentity, ready, controller, client };
}

function retryFixture(policy: AutoMountRetryPolicy = {}, mountPoint = 'V:\\') {
  const profile = { ...draft, mountPoint };
  const setup = fixture([profile], true, 'win32', true, ['cmount'], { retryDelaysMs: [10], ...policy });
  const fallback = setup.fetch.getMockImplementation()!;
  const requestMount = vi.fn((respond: () => Promise<Response>) => respond());
  setup.fetch.mockImplementation(async (url, init) => String(url).endsWith('/mount/mount')
    ? requestMount(() => fallback(url, init)) : fallback(url, init));
  return { ...setup, profile, requestMount };
}

const mountError = (error = 'lookup example.invalid: no such host') => Response.json({ error }, { status: 500 });

afterEach(() => vi.unstubAllGlobals());

describe('MountManager', () => {
  it.skipIf(process.platform === 'win32')('mounts advertised NFS on managed macOS without FUSE while blocking FUSE mount types', async () => {
    const directory = await mkdtemp(join(process.cwd(), '.mount-test-'));
    try {
      const mountPoint = join(directory, 'vault');
      const profile = { ...draft, mountPoint, mountType: 'nfsmount' };
      const { mounts, active, fetch } = fixture([profile], true, 'darwin', false, ['cmount', 'nfsmount']);
      await expect(mounts.mountProfile(profile.id)).resolves.toBe(await realpath(directory) + '/vault');
      expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toMatchObject({ mountType: 'nfsmount' });
      active.clear();
      await mounts.save({ ...profile, mountType: 'cmount' });
      await expect(mounts.mountProfile(profile.id)).rejects.toThrow('requires a local mount backend');
      expect(active.size).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('maps vfs and mount settings to the rclone option names', () => {
    expect(mountOptions(draft)).toEqual({
      fs: 'vault:subdir', mountPoint: draft.mountPoint, mountType: 'cmount', mountOpt: { ExtraFlags: ['-o', 'ro'] },
      vfsOpt: { CacheMode: 'writes', CacheMaxSize: '2G', CacheMaxAge: '12h', ReadOnly: true },
    });
  });

  it('saves advanced options and sends their typed values to mount/mount', async () => {
    const { mounts, fetch } = fixture([draft]);
    const profile = await mounts.save({
      ...draft,
      mountOpts: { VolumeName: 'Test volume', CaseInsensitive: 'false', DirectIO: true },
      vfsOpts: { HandleCaching: '6s', ChunkSize: '128Mi', ChunkStreams: 3, DirPerms: '0755', CaseInsensitive: true },
    });
    expect(profile.mountOpts?.CaseInsensitive).toBe('false');
    await mounts.mountProfile(profile.id);
    expect(String(fetch.mock.lastCall?.[0])).toBe('http://localhost:5572/mount/mount');
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toEqual({
      fs: 'vault:subdir', mountPoint: draft.mountPoint, mountType: 'cmount',
      mountOpt: { ExtraFlags: ['-o', 'ro'], VolumeName: 'Test volume', CaseInsensitive: false, DirectIO: true },
      vfsOpt: {
        CacheMode: 'writes', CacheMaxSize: '2G', CacheMaxAge: '12h', ReadOnly: true,
        HandleCaching: '6s', ChunkSize: '128Mi', ChunkStreams: 3, DirPerms: '0755', CaseInsensitive: true,
      },
    });
  });

  it.each<Partial<Pick<MountProfile, 'mountOpts' | 'vfsOpts'>>>([
    { mountOpts: { ExtraFlags: 'shadowed' } },
    { vfsOpts: { ReadOnly: false } },
    { mountOpts: { Daemon: true } },
    { vfsOpts: { DirectIO: true } },
    { mountOpts: { debug_fuse: true } },
    { mountOpts: { DirectIO: 'true' } },
    { mountOpts: { CaseInsensitive: 'unset' } },
    { mountOpts: { VolumeName: 'test\x00name' } },
    { vfsOpts: { ChunkStreams: 1.5 } },
    { vfsOpts: { UID: -1 } },
    { vfsOpts: { DirPerms: '999' } },
    { vfsOpts: { HandleCaching: 'soon' } },
    { vfsOpts: { ChunkSize: 'lots' } },
  ])('rejects invalid overrides at save and RC serialization (%j)', async (invalid) => {
    const { mounts } = fixture([draft]);
    const profile = { ...draft, ...invalid };
    await expect(mounts.save(profile)).rejects.toThrow(/option|Invalid value/);
    expect(() => mountOptions(profile)).toThrow(/option|Invalid value/);
    expect(mounts.list()).toEqual([draft]);
  });

  it('creates and updates profiles, and restricts paths used to reveal a mount', async () => {
    const { mounts, reveal, active, rc, verifyIdentity } = fixture([], true);
    const { id: _, ...withoutId } = draft;
    const injected = { configId: 'injected' };
    await expect(mounts.save({ ...withoutId, mountPoint: 'relative' })).rejects.toThrow('absolute mount point');
    const profile = await mounts.save({ ...withoutId, ...injected, vfsCacheMode: undefined });
    expect(profile).toMatchObject({ vfsCacheMode: 'full', configId: draft.configId });
    verifyIdentity.mockResolvedValue({ configId: 'different', sessionId: 'session' });
    await expect(mounts.save({ ...profile, ...injected, name: 'New name' }))
      .resolves.toMatchObject({ name: 'New name', configId: draft.configId });
    verifyIdentity.mockRejectedValueOnce(new Error('Disconnected'));
    await expect(mounts.save({ ...withoutId, mountPoint: resolve('out/unverified') })).rejects.toThrow('Disconnected');
    expect(mounts.list()).toHaveLength(1);
    await expect(mounts.revealMount(resolve('out/other'))).rejects.toThrow('Unknown mount point');
    await expect(mounts.revealMount(profile.mountPoint)).rejects.toThrow('Unknown mount point');
    active.set(profile.mountPoint, { Fs: 'vault:subdir', MountPoint: profile.mountPoint });
    await mounts.revealMount((await rc.mounts())[0]!.id);
    expect(reveal).toHaveBeenCalledWith(profile.mountPoint);
    mounts.delete(profile.id);
    expect(mounts.list()).toEqual([]);
  });

  it('passes an attached Windows mount point through the daemon without touching the local shell', async () => {
    const { mounts, reveal, fetch } = fixture([], false, 'win32');
    const profile = await mounts.save({ ...draft, id: undefined, mountPoint: 'x:' });
    expect(profile.mountPoint).toBe('X:\\');
    await expect(mounts.mountProfile(profile.id)).resolves.toBe('X:\\');
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toMatchObject({ mountPoint: 'X:\\' });
    await expect(mounts.revealMount(profile.mountPoint)).rejects.toThrow('rclone host');
    expect(reveal).not.toHaveBeenCalled();
  });

  it('renames an existing profile with its saved mount point while offline', async () => {
    const profile = { ...draft, mountPoint: '/mnt/vault' };
    const { mounts } = fixture([profile], false, null);
    const renamed = { ...profile, name: 'Renamed vault' };
    await expect(mounts.save(renamed)).resolves.toEqual(renamed);
    expect(mounts.list()).toEqual([renamed]);
  });

  it('rejects changing an existing profile mount point while offline', async () => {
    const profile = { ...draft, mountPoint: '/mnt/vault' };
    const { mounts } = fixture([profile], false, null);
    await expect(mounts.save({ ...profile, name: 'Renamed vault', mountPoint: '/mnt/new-vault' }))
      .rejects.toThrow('Connect to rclone to verify the mount point');
    expect(mounts.list()).toEqual([profile]);
  });

  it.each(['C:/foo/..', '//server/share', '//server/share/'])('rejects Windows filesystem roots after normalization (%s)', async (mountPoint) => {
    const { mounts } = fixture([], false, 'win32');
    await expect(mounts.save({ ...draft, id: undefined, mountPoint })).rejects.toThrow('filesystem root');
  });

  it('saves a Windows profile alongside an existing POSIX profile', async () => {
    const { mounts } = fixture([{ ...draft, mountPoint: '/mnt/vault' }], false, 'win32');
    await expect(mounts.save({ ...draft, id: undefined, mountPoint: 'X:' })).resolves.toMatchObject({ mountPoint: 'X:\\' });
    expect(mounts.list()).toHaveLength(2);
  });

  it('allows the same mount point on different attached endpoints', async () => {
    const { mounts } = fixture([], false, 'win32');
    const profile = { ...draft, id: undefined, mountPoint: 'X:\\' };
    const first = configIdentity('attached', null, 'https://a.example/', 'C:\\rclone.conf')!;
    const second = configIdentity('attached', null, 'https://b.example/', 'C:\\rclone.conf')!;
    await mounts.save(profile, first);
    await expect(mounts.save(profile, second)).resolves.toMatchObject({ configId: second, mountPoint: profile.mountPoint });
    expect(mounts.list()).toHaveLength(2);
  });

  it.each([
    { mode: 'managed', endpoint: null },
    { mode: 'attached', endpoint: 'https://a.example/' },
  ] as const)('rejects the same mount point across $mode configs on the same host', async ({ mode, endpoint }) => {
    const { mounts } = fixture([], mode === 'managed', 'win32');
    const profile = { ...draft, id: undefined, mountPoint: 'X:\\' };
    const firstPath = 'C:\\first.conf';
    const secondPath = 'C:\\second.conf';
    const first = configIdentity(mode, firstPath, endpoint, firstPath)!;
    const second = configIdentity(mode, secondPath, endpoint, secondPath)!;
    await mounts.save(profile, first);
    await expect(mounts.save(profile, second)).rejects.toThrow('A profile already uses that mount point.');
    expect(mounts.list()).toHaveLength(1);
  });

  it('rejects binding a mount point already used on the destination host', () => {
    const first = configIdentity('attached', null, 'https://a.example/', 'C:\\rclone.conf')!;
    const second = configIdentity('attached', null, 'https://b.example/', 'C:\\rclone.conf')!;
    const bound = { ...draft, configId: first, mountPoint: 'X:\\' };
    const unbound = { ...draft, id: 'unbound', configId: null, mountPoint: 'x:' };
    const { mounts } = fixture([bound, unbound], false, 'win32');
    const before = structuredClone(mounts.list());

    expect(() => mounts.bind(unbound.id, first)).toThrow('A profile already uses that mount point.');
    expect(mounts.list()).toEqual(before);
    mounts.bind(unbound.id, second);
    expect(mounts.list()).toEqual([bound, { ...unbound, configId: second }]);
  });

  it('blocks local reveal even when an attached mount point matches an existing desktop directory', async () => {
    const path = process.cwd();
    const { mounts, fetch, reveal } = fixture([{ ...draft, mountPoint: path }]);
    await expect(mounts.revealMount(path)).rejects.toThrow('rclone host');
    expect(fetch).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  });

  it('validates remote existence and reports mount failures', async () => {
    const { mounts, notify } = fixture([{ ...draft, remote: 'missing' }]);
    await expect(mounts.mountProfile(draft.id)).rejects.toThrow('Unknown rclone remote');
    expect(notify).toHaveBeenCalledWith('mountFailed', 'Mount failed', 'Vault');
  });

  it.each(['current', 'legacy'])('skips attached auto-mount and supports explicit mount and unmount (%s response)', async (response) => {
    const { mounts, fetch, notify, active, rc, ready } = fixture([draft]);
    if (response === 'legacy') {
      const respond = fetch.getMockImplementation()!;
      fetch.mockImplementation(async (url, init) => {
        const result = await respond(url, init);
        return new URL(String(url)).pathname === '/mount/mount' ? Response.json({}) : result;
      });
    }
    await mounts.autoMount(ready);
    expect(fetch).not.toHaveBeenCalled();
    await expect(mounts.mountProfile(draft.id)).resolves.toBe(draft.mountPoint);
    expect(notify).toHaveBeenCalledWith('mountReady', 'Mount ready', 'Vault');
    await mounts.unmount((await rc.mounts())[0]!.id);
    expect(active.size).toBe(0);
  });

  it('matches equivalent Windows drive paths only when the filesystem also matches', async () => {
    const profile = { ...draft, mountPoint: 'X:\\' };
    const { mounts, active, rc } = fixture([profile], false, 'win32');
    active.set('x:', { MountPoint: 'x:', Fs: 'vault:subdir' });
    const observed = await rc.observeMounts(true);
    await expect(associateMounts(observed, [profile], { platform: 'win32', local: false }))
      .resolves.toMatchObject([{ profileId: profile.id }]);
    await expect(mounts.mountProfile(profile.id)).resolves.toBe('x:');
    active.set('x:', { MountPoint: 'x:', Fs: 'other:subdir' });
    await expect(associateMounts(await rc.observeMounts(true), [profile], { platform: 'win32', local: false }))
      .resolves.toMatchObject([{ profileId: null }]);
    await expect(mounts.mountProfile(profile.id)).rejects.toThrow('Another filesystem');
    await expect(mounts.unmount(observed[0]!.view.id)).rejects.toThrow('The active mount changed');
    expect(active.has('x:')).toBe(true);
  });

  it('opens a managed Windows drive-letter mount as an absolute drive root', async () => {
    const { mounts, active, reveal, rc } = fixture([], true, 'win32');
    active.set('x:', { Fs: 'vault:subdir', MountPoint: 'x:' });
    await mounts.revealMount((await rc.mounts(true))[0]!.id);
    expect(reveal).toHaveBeenCalledWith('X:\\');
  });

  it.each(['vault:subdir', 'other:subdir'])('leaves equivalent active destinations unassociated even with source %s', async (source) => {
    const profile = { ...draft, mountPoint: 'X:\\' };
    const { mounts, active, rc } = fixture([profile], false, 'win32');
    active.set('x:', { MountPoint: 'x:', Fs: 'vault:subdir' });
    active.set('X:\\', { MountPoint: 'X:\\', Fs: source });
    await expect(associateMounts(await rc.observeMounts(true), [profile], { platform: 'win32', local: false }))
      .resolves.toMatchObject([{ profileId: null, mountPoint: 'x:' }, { profileId: null, mountPoint: 'X:\\' }]);
    await expect(mounts.mountProfile(profile.id)).rejects.toThrow('Another filesystem');
  });

  it.skipIf(process.platform === 'win32')('uses the resolved local path for new mounts and associates directory aliases', async () => {
    const directory = await mkdtemp(join(process.cwd(), '.mount-test-'));
    try {
      const target = join(directory, 'target');
      const alias = join(directory, 'alias');
      await mkdir(target);
      await symlink(target, alias);
      const actual = await realpath(target);
      const profile = { ...draft, mountPoint: alias };
      const { mounts, active, rc, notify } = fixture([profile], true);
      await expect(mounts.mountProfile(profile.id)).resolves.toBe(actual);
      expect(active.has(actual)).toBe(true);
      const observed = await rc.observeMounts(false);
      await expect(associateMounts(observed, [profile], { platform: process.platform, local: true }))
        .resolves.toMatchObject([{ profileId: profile.id }]);
      await expect(associateMounts(observed, [profile], { platform: process.platform, local: false }))
        .resolves.toMatchObject([{ profileId: null }]);
      await expect(mounts.mountProfile(profile.id)).resolves.toBe(actual);
      expect(notify).toHaveBeenCalledExactlyOnceWith('mountReady', 'Mount ready', profile.name);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('creates missing managed directories, auto-mounts once, and supports unmount all', async () => {
    const directory = await mkdtemp(join(process.cwd(), '.mount-test-'));
    try {
      const mountPoint = join(directory, 'vault');
      const { mounts, notify, active, ready } = fixture([{ ...draft, mountPoint }], true);
      await mounts.autoMount(ready);
      await mounts.autoMount(ready);
      expect((await stat(mountPoint)).isDirectory()).toBe(true);
      expect(active.size).toBe(1);
      expect(notify).toHaveBeenCalledExactlyOnceWith('mountReady', 'Mount ready', 'Vault');
      await mounts.unmountAll();
      expect(active.size).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('recovers after backoff while unrelated manual mounts proceed', async () => {
    let started!: () => void;
    let resume!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const sleep = vi.fn(() => new Promise<void>((resolve) => { resume = resolve; started(); }));
    const { mounts, ready, notify, requestMount } = retryFixture({ sleep });
    requestMount.mockResolvedValueOnce(mountError());
    const other = await mounts.save({ ...draft, id: undefined, autoMount: false, name: 'Other', mountPoint: 'W:\\' });
    const run = mounts.autoMount(ready);
    await waiting;
    expect(sleep).toHaveBeenCalledExactlyOnceWith(10, expect.any(AbortSignal));
    expect(notify).not.toHaveBeenCalled();
    await expect(mounts.mountProfile(other.id)).resolves.toBe(other.mountPoint);
    resume();
    await run;
    expect(requestMount).toHaveBeenCalledTimes(3);
    expect(notify.mock.calls).toEqual([['mountReady', 'Mount ready', 'Other'], ['mountReady', 'Mount ready', 'Vault']]);
  });

  it('resumes auto-mount after the managed RC connection returns', async () => {
    const sleep = vi.fn(async () => {});
    const { mounts, ready, notify, requestMount, client } = retryFixture({ sleep, retryDelaysMs: [10, 20] });
    requestMount.mockResolvedValueOnce(mountError());
    client.mockImplementation(() => {
      if (sleep.mock.calls.length === 1) throw new Error('Connect to rclone first.');
      return ready.client;
    });
    await mounts.autoMount(ready);
    expect(notify).toHaveBeenCalledExactlyOnceWith('mountReady', 'Mount ready', 'Vault');
  });

  it('keeps a sleeping retry when the profile is renamed', async () => {
    const sleep = vi.fn(async (_ms: number, _signal: AbortSignal) => {
      await mounts.save({ ...profile, name: 'Renamed' });
    });
    const { mounts, profile, ready, notify, requestMount } = retryFixture({ sleep }, 'v:');
    requestMount.mockResolvedValueOnce(mountError());
    await mounts.autoMount(ready);
    expect(sleep.mock.lastCall?.[1].aborted).toBe(false);
    expect(requestMount).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledExactlyOnceWith('mountReady', 'Mount ready', 'Renamed');
  });

  it.each([
    ['delay exhaustion', undefined, undefined, 2],
    ['window exhaustion', 9, undefined, 1],
    ['permanent failure', undefined, 'invalid_grant', 1],
  ] as const)('emits one mountFailed on %s', async (_scenario, maxWindowMs, error, attempts) => {
    const sleep = vi.fn(async () => {});
    const { mounts, ready, notify, requestMount } = retryFixture({ maxWindowMs, sleep, now: () => 0 });
    requestMount.mockImplementation(async () => mountError(error));
    await mounts.autoMount(ready);
    expect(requestMount).toHaveBeenCalledTimes(attempts);
    expect(sleep).toHaveBeenCalledTimes(attempts - 1);
    expect(notify).toHaveBeenCalledExactlyOnceWith('mountFailed', 'Mount failed', 'Vault');
  });

  it.each([true, false])('reconciles an ambiguous mount success (visible immediately: %s)', async (immediately) => {
    const sleep = vi.fn(async () => { active.set(profile.mountPoint, { Fs: 'vault:subdir', MountPoint: profile.mountPoint }); });
    const { mounts, ready, notify, fetch, requestMount, active, profile } = retryFixture({ sleep });
    requestMount.mockImplementationOnce(async (respond) => {
      if (immediately) await respond();
      throw new TypeError('Connection lost');
    });
    await mounts.autoMount(ready);
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/mount/listmounts'))).toHaveLength(immediately ? 2 : 3);
    expect(requestMount).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(immediately ? 0 : 1);
    expect(notify).toHaveBeenCalledExactlyOnceWith('mountReady', 'Mount ready', 'Vault');
  });

  it.each(['daemon abort', 'new run', 'manual mount', 'unmount', 'unmount all', 'delete', 'disable', 'update'])(
    'cancels the sleeping retry on %s without a failure notice', async (action) => {
      let started!: (signal: AbortSignal) => void;
      const waiting = new Promise<AbortSignal>((resolve) => { started = resolve; });
      const sleep = (_ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        started(signal);
      });
      const { mounts, profile, ready, controller, notify, rc, active, requestMount } = retryFixture({ sleep });
      requestMount.mockResolvedValueOnce(mountError());
      const run = mounts.autoMount(ready);
      const signal = await waiting;
      switch (action) {
        case 'daemon abort': controller.abort(); break;
        case 'new run': await mounts.autoMount(ready); break;
        case 'manual mount': await mounts.mountProfile(profile.id); break;
        case 'unmount':
          active.set('v:', { Fs: 'vault:subdir', MountPoint: 'v:' });
          await mounts.unmount((await rc.mounts(true))[0]!.id);
          expect(active.size).toBe(0);
          break;
        case 'unmount all': await mounts.unmountAll(); break;
        case 'delete': mounts.delete(profile.id); break;
        case 'disable': await mounts.save({ ...profile, autoMount: false }); break;
        case 'update': await mounts.save({ ...profile, mountPoint: 'Y:\\' }); break;
      }
      expect(signal.aborted).toBe(true);
      await run;
      expect(requestMount).toHaveBeenCalledTimes(action === 'manual mount' || action === 'new run' ? 2 : 1);
      expect(notify).not.toHaveBeenCalledWith('mountFailed', expect.anything(), expect.anything());
    },
  );
});
