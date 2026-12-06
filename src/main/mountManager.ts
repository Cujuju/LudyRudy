import { randomUUID } from 'node:crypto';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { parse } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { DaemonScope, MountProfile } from '@shared/types';
import type { DesktopApi } from '@shared/ipc';
import { VFS_CACHE_MODES } from '@shared/types';
import type { NoticeKind } from '@shared/notice';
import { validateOptionMap } from '@shared/mountOptions';
import { mountPrerequisitesMet, mountTypeAdvertised } from '@shared/mountCapabilities';
import { isDaemonAbsolute } from './daemonPaths';
import { mountIdentity, mountPath } from './mountIdentity';
import { RcloneHttpError, RcloneTimeoutError, RcloneUnavailableError, remoteFs, validRemoteName, type RcMountOptions } from './rcloneClient';
import { configHost } from './rcloneIdentity';
import type { ManagedReady, RcloneSupervisor } from './rcloneSupervisor';
import { createSerialQueue } from './serialQueue';

export type Notify = (kind: NoticeKind, title: string, body: string) => void;

interface MountContext extends Pick<RcloneSupervisor, 'client' | 'verifyIdentity' | 'logInfo'> {
  profiles: () => MountProfile[];
  save: (profiles: MountProfile[]) => void;
  defaults: () => MountProfile['vfsCacheMode'];
  managed: () => boolean;
  mountBackendAvailable: () => boolean;
  platform: () => string | null;
  notify: Notify;
  reveal: (path: string) => Promise<string>;
}

export interface AutoMountRetryPolicy {
  retryDelaysMs?: readonly number[];
  maxWindowMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

const AUTO_MOUNT_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 20_000, 20_000] as const;
const AUTO_MOUNT_MAX_WINDOW_MS = 90_000;
type AutoMountAttempt = { event: ManagedReady; active: () => boolean; unconfirmed: boolean };

function ambiguousMountError(error: unknown): boolean {
  return error instanceof RcloneUnavailableError || error instanceof RcloneTimeoutError;
}

export function mountOptions(profile: MountProfile): RcMountOptions {
  const mountOpt = validateOptionMap('mount', profile.mountOpts);
  // rclone's nested JSON tristate accepts booleans. An omitted key inherits the daemon default.
  if (typeof mountOpt?.CaseInsensitive === 'string') mountOpt.CaseInsensitive = mountOpt.CaseInsensitive === 'true';
  return {
    fs: remoteFs(profile.remote, profile.remotePath), mountPoint: profile.mountPoint,
    ...(profile.mountType ? { mountType: profile.mountType } : {}),
    mountOpt: { ...mountOpt, ExtraFlags: profile.extraFlags },
    vfsOpt: {
      ...validateOptionMap('vfs', profile.vfsOpts),
      CacheMode: profile.vfsCacheMode, ReadOnly: profile.readOnly,
      ...(profile.vfsCacheMaxSize ? { CacheMaxSize: profile.vfsCacheMaxSize } : {}),
      ...(profile.vfsCacheMaxAge ? { CacheMaxAge: profile.vfsCacheMaxAge } : {}),
    },
  };
}

function storedMountPath(path: string, platform: string | null): string | undefined {
  try { return mountPath(path, platform); } catch { return undefined; }
}

export function openMountManager(context: MountContext, policy: AutoMountRetryPolicy = {}) {
  const serialize = createSerialQueue();
  const { retryDelaysMs = AUTO_MOUNT_RETRY_DELAYS_MS, maxWindowMs = AUTO_MOUNT_MAX_WINDOW_MS,
    sleep = (ms, signal) => delay(ms, undefined, { signal }), now = () => performance.now() } = policy;
  let pendingAutoMounts = new Map<string, AbortController>();
  const cancelAutoMounts = () => { for (const controller of pendingAutoMounts.values()) controller.abort(); };
  const mountFailed = (profile: MountProfile) => context.notify('mountFailed', 'Mount failed', profile.name);

  function profileFor(id: string): MountProfile {
    const profile = context.profiles().find((entry) => entry.id === id);
    if (!profile) throw new Error('Unknown mount profile.');
    return profile;
  }

  function assertMountPointAvailable(id: string | undefined, configId: string | null, mountPoint: string | undefined, platform: string | null) {
    if (mountPoint === undefined) return;
    const host = configHost(configId);
    if (context.profiles().some((entry) => {
      if (entry.id === id) return false;
      const entryHost = configHost(entry.configId);
      if (host !== null && entryHost !== null && host !== entryHost) return false;
      return storedMountPath(entry.mountPoint, platform) === mountPoint;
    })) {
      throw new Error('A profile already uses that mount point.');
    }
  }

  function mount(profile: MountProfile, automatic?: undefined, verify?: () => Promise<DaemonScope>): Promise<string>;
  function mount(profile: MountProfile, automatic: AutoMountAttempt): Promise<string | undefined>;
  async function mount(profile: MountProfile, automatic?: AutoMountAttempt, verify: () => Promise<DaemonScope> = context.verifyIdentity): Promise<string | undefined> {
    try {
      const rc = automatic?.event.client ?? context.client();
      const identity = automatic && profile.configId === null ? null : await verify();
      if (automatic && (!automatic.active() || (identity && identity.sessionId !== automatic.event.sessionId))) return;
      const scopeError = profile.configId === null ? 'Bind this mount to the current rclone configuration first.'
        : profile.configId !== identity?.configId ? 'This mount belongs to a different rclone configuration.' : null;
      if (scopeError) {
        if (!automatic) throw new Error(scopeError);
        context.logInfo(`Skipped auto-mount for ${profile.name}. ${scopeError}`);
        return;
      }
      const platform = context.platform();
      const windows = platform === 'win32';
      const local = context.managed();
      if (!validRemoteName(profile.remote, windows)) throw new Error('Invalid rclone remote name.');
      let path = mountPath(profile.mountPoint, platform);
      const { remotes } = await rc.call('config/listremotes');
      if (automatic && !automatic.active()) return;
      if (!remotes?.includes(profile.remote)) throw new Error('Unknown rclone remote.');
      const mountHost = mountIdentity({ platform, local });
      if (local && !windows) {
        if (!automatic && (!context.managed() || rc !== context.client())) throw new Error('The rclone daemon changed during mount setup.');
        await mkdir(path, { recursive: true });
        const resolved = await realpath(path);
        if (!(await stat(resolved)).isDirectory() || resolved === parse(resolved).root) throw new Error('Invalid mount directory.');
        path = resolved;
      }
      const options = mountOptions({ ...profile, mountPoint: path });
      const ready = (mountPoint: string) => {
        context.notify('mountReady', 'Mount ready', profile.name);
        return mountPoint;
      };
      const reconcile = async (mountPoint: string) => {
        if (!automatic?.active()) return;
        const live = await verify();
        if (automatic.active() && live.sessionId === identity?.sessionId && live.configId === identity.configId) return ready(mountPoint);
      };
      const mounts = await rc.observeMounts(windows);
      const matching = await mountHost.atPoint(mounts, path);
      if (automatic && !automatic.active()) return;
      if (!automatic && rc !== context.client()) throw new Error('The rclone daemon changed during mount setup.');
      if (matching.length) {
        const [active] = matching;
        if (matching.length === 1 && active?.source === mountHost.source(profile)) {
          return automatic?.unconfirmed ? await reconcile(active.view.mountPoint) : active.view.mountPoint;
        }
        throw new Error('Another filesystem already uses that mount point.');
      }
      if (windows && mounts.some(({ view }) => mountHost.checkPoint(view.mountPoint)?.toLowerCase() === path.toLowerCase())) {
        throw new Error('A mount already uses a path that differs only in letter case.');
      }
      if (!mountTypeAdvertised(options.mountType, await rc.mountTypes())) throw new Error('This mount type is unavailable in the daemon.');
      if (!mountPrerequisitesMet(options.mountType, platform, local, context.mountBackendAvailable())) {
        throw new Error('This mount type requires a local mount backend. Choose an available type or install its prerequisites.');
      }
      if (automatic && !automatic.active()) return;
      const current = await verify();
      if (automatic && !automatic.active()) return;
      if ((!automatic && rc !== context.client()) || current.sessionId !== identity?.sessionId || current.configId !== identity.configId) {
        if (automatic) return;
        throw new Error('The rclone daemon changed during mount setup.');
      }
      try {
        const { mountPoint } = automatic
          ? await rc.callWithSignal('mount/mount', automatic.event.signal, options) : await rc.call('mount/mount', options);
        if (!automatic || automatic.active()) return ready(mountPoint ?? options.mountPoint);
      } catch (error) {
        if (!automatic || !ambiguousMountError(error)) throw error;
        automatic.unconfirmed = true;
        if (!automatic.active()) return;
        const observed = await rc.observeMounts(windows).catch(() => []);
        const [match, extra] = await mountHost.atPoint(observed, path);
        if (!match || extra || match.source !== mountHost.source(profile)) throw error;
        return await reconcile(match.view.mountPoint);
      }
    } catch (error) {
      if (!automatic) mountFailed(profile);
      throw error;
    }
  }

  async function mountWithRetry(id: string, event: ManagedReady, signal: AbortSignal): Promise<void> {
    const connection = (throwOnDisconnect = false) => {
      if (signal.aborted || !context.managed()) return 'cancelled';
      try { return context.client() === event.client ? 'connected' : 'cancelled'; } catch (cause) {
        if (throwOnDisconnect) throw new RcloneUnavailableError('The managed rclone connection is unavailable.', { cause });
        return 'disconnected';
      }
    };
    const automatic = { event, active: () => connection(true) === 'connected', unconfirmed: false };
    let deadline: number | undefined;
    for (const retryDelay of [...retryDelaysMs, undefined]) {
      const next = await serialize(async () => {
        const profile = context.profiles().find((entry) => entry.id === id && entry.autoMount);
        if (!profile || connection() === 'cancelled') return;
        const started = now();
        deadline ??= started + maxWindowMs;
        if (started <= deadline) {
          try {
            if (automatic.active()) await mount(profile, automatic);
            return;
          } catch (error) {
            const state = connection();
            if (state === 'cancelled') return;
            const transient = state === 'disconnected' || ambiguousMountError(error) || (error instanceof RcloneHttpError && error.transient);
            if (transient && retryDelay !== undefined && now() + retryDelay <= deadline) return retryDelay;
          }
        }
        mountFailed(profile);
      });
      if (next === undefined || signal.aborted) return;
      await sleep(next, signal).catch((error: unknown) => { if (!signal.aborted) throw error; });
    }
  }

  return {
    list: context.profiles,
    async save(draft: Parameters<DesktopApi['saveMountProfile']>[1], verifiedConfigId?: string): Promise<MountProfile> {
      const platform = context.platform();
      if (!validRemoteName(draft?.remote, platform === 'win32')) throw new Error('Invalid rclone remote name.');
      if (typeof draft.name !== 'string' || !draft.name.trim() || typeof draft.remotePath !== 'string' ||
        (draft.vfsCacheMode !== undefined && !VFS_CACHE_MODES.includes(draft.vfsCacheMode))) throw new Error('Invalid mount profile.');
      const existing = draft.id !== undefined ? profileFor(draft.id) : undefined;
      const mountPoint = platform === null && existing?.mountPoint === draft.mountPoint ? existing.mountPoint
        : mountPath(draft.mountPoint, platform);
      const configId = existing ? existing.configId
        : verifiedConfigId ?? (await context.verifyIdentity()).configId;
      assertMountPointAvailable(draft.id, configId, mountPoint, platform);
      const profile = {
        ...draft, id: draft.id ?? randomUUID(), configId, mountPoint, vfsCacheMode: draft.vfsCacheMode ?? context.defaults(),
        mountOpts: validateOptionMap('mount', draft.mountOpts), vfsOpts: validateOptionMap('vfs', draft.vfsOpts),
      };
      context.save([...context.profiles().filter(({ id }) => id !== profile.id), profile]);
      const saved = profileFor(profile.id);
      if (!saved.autoMount || !existing ||
        (storedMountPath(existing.mountPoint, platform) ?? existing.mountPoint) !== profile.mountPoint ||
        (Object.keys({ ...existing, ...saved }) as (keyof MountProfile)[])
          .some((key) => key !== 'name' && key !== 'mountPoint' && !isDeepStrictEqual(existing[key], saved[key]))) {
        pendingAutoMounts.get(profile.id)?.abort();
      }
      return saved;
    },
    delete(id: string): void {
      profileFor(id);
      context.save(context.profiles().filter((profile) => profile.id !== id));
      pendingAutoMounts.get(id)?.abort();
    },
    bind(id: string, configId: string): void {
      const profile = profileFor(id);
      const platform = context.platform();
      assertMountPointAvailable(id, configId, storedMountPath(profile.mountPoint, platform), platform);
      context.save(context.profiles().map((profile) => profile.id === id ? { ...profile, configId } : profile));
    },
    mountProfile(id: string, verify?: () => Promise<DaemonScope>): Promise<string> {
      pendingAutoMounts.get(id)?.abort();
      return serialize(() => mount(profileFor(id), undefined, verify));
    },
    unmount(id: string, recheck?: () => Promise<DaemonScope>): Promise<void> {
      return serialize(async () => {
        const rc = context.client();
        const platform = context.platform();
        const mount = (await rc.observeMounts(platform === 'win32')).find(({ view }) => view.id === id);
        const host = mountIdentity({ platform, local: context.managed() });
        const matching = mount && await Promise.all(context.profiles().map(async (profile) => {
          const pending = pendingAutoMounts.get(profile.id);
          if (pending && (await host.atPoint([mount], profile.mountPoint)).length) return pending;
        }));
        if (recheck) await recheck();
        if (!mount || rc !== context.client()) throw new Error('The active mount changed. Refresh and try again.');
        await rc.call('mount/unmount', { mountPoint: mount.view.mountPoint });
        for (const pending of matching ?? []) pending?.abort();
      });
    },
    unmountAll(recheck?: () => Promise<DaemonScope>): Promise<void> {
      cancelAutoMounts();
      return serialize(async () => {
        if (recheck) await recheck();
        await context.client().call('mount/unmountall');
      });
    },
    async revealMount(id: string): Promise<void> {
      if (!context.managed()) throw new Error('Open this mount point on the rclone host.');
      const rc = context.client();
      const platform = context.platform();
      const mount = (await rc.mounts(platform === 'win32')).find((entry) => entry.id === id);
      if (!mount) throw new Error('Unknown mount point.');
      const point = mountPath(mount.mountPoint, platform);
      if (!context.managed() || rc !== context.client()) throw new Error('The rclone connection changed.');
      const shellPath = isDaemonAbsolute(mount.mountPoint, platform) ? mount.mountPoint : point;
      if (await context.reveal(shellPath)) throw new Error('Could not open the mount point.');
    },
    async autoMount(event: ManagedReady): Promise<void> {
      if (!context.managed() || event.signal.aborted) return;
      cancelAutoMounts();
      const pending = new Map(context.profiles().filter(({ autoMount }) => autoMount).map(({ id }) => [id, new AbortController()]));
      pendingAutoMounts = pending;
      await Promise.all(Array.from(pending, async ([id, controller]) => {
        const signal = AbortSignal.any([event.signal, controller.signal]);
        try { await mountWithRetry(id, event, signal); } finally { pending.delete(id); }
      }));
    },
  };
}
