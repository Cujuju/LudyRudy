import { posix } from 'node:path';
import { remotePath } from '@shared/remotePath';
import type { DirectoryRef, EntryRef, RemoteEntry } from '@shared/types';
import { emptyIfPathMissing, remoteFs, type RcFile, type RcloneClient, type RemoteConfigIdentity } from './rcloneClient';
import { readSession } from './rcloneIdentity';
import type { RcloneSupervisor } from './rcloneSupervisor';

const VERIFIED_PROVIDERS = new Map([
  ['drive', {
    // Drive ties the app data space and resource key to the configured root.
    canPin: (config: RemoteConfigIdentity) => !config.appDataRoot && !config.hasResourceKey,
    // These Drive options replace the root's parent query with a virtual listing.
    overrides: { shared_with_me: 'false', starred_only: 'false' },
  }],
]);
const FOLDER_CHANGED = 'This folder changed on the remote. Refresh and try again.';
const FILE_CHANGED = 'This file changed on the remote. Refresh and try again.';
// With show_all_gdocs, rclone lists native Docs with their raw names and MIME types and still resolves their export aliases.
const GOOGLE_APPS_MIME_PREFIX = 'application/vnd.google-apps.';

interface FolderPinning {
  ids: Set<string>;
  session?: Promise<string | undefined>;
}

function entryName(name: string, platform: string | null): string {
  if (remotePath(name, false, platform) !== name || name.includes('/')) throw new Error('Invalid remote path.');
  return name;
}

function matchingEntry(entries: RemoteEntry[], name: string, kind: 'folder' | 'file'): RemoteEntry | undefined {
  const isDir = kind === 'folder';
  const matches = entries.filter((entry) => entry.isDir === isDir && entry.name === name);
  if (matches.length > 1) throw new Error(`More than one ${kind} named ${name}. Rename one in the provider and try again.`);
  if (!isDir) {
    const doc = entries.find((entry) => !entry.isDir && entry.mimeType.startsWith(GOOGLE_APPS_MIME_PREFIX)
      && name.startsWith(`${entry.name}.`));
    if (doc) throw new Error(`${name} can resolve to the Google Docs file ${doc.name}. Rename one in the provider and try again.`);
  }
  return matches[0];
}

export function openDirectories(daemon: RcloneSupervisor) {
  const pinningByClient = new WeakMap<RcloneClient, WeakMap<RemoteConfigIdentity, FolderPinning>>();

  function folderPinning(rc: RcloneClient, config: RemoteConfigIdentity): FolderPinning {
    const byConfig = pinningByClient.get(rc) ?? new WeakMap<RemoteConfigIdentity, FolderPinning>();
    pinningByClient.set(rc, byConfig);
    const pinning = byConfig.get(config) ?? { ids: new Set<string>() };
    byConfig.set(config, pinning);
    return pinning;
  }

  function directoryFs(dir: DirectoryRef) {
    const rc = daemon.forRemote(dir.remote);
    const epoch = daemon.remoteInventoryEpoch();
    const { daemon: { hostPlatform, sessionId }, remotes } = daemon.current();
    const path = remotePath(dir.path, true, hostPlatform);
    const remote = remotes.find(({ name }) => name === dir.remote);
    const config = remote && daemon.remoteConfigIdentity(dir.remote);
    const provider = remote && VERIFIED_PROVIDERS.get(remote.type);
    const overrides = config && provider?.canPin(config) ? provider.overrides : undefined;
    const pinning = config && overrides ? folderPinning(rc, config) : undefined;
    const pinnedFs = dir.id && pinning?.ids.has(dir.id) ? { _name: dir.remote, root_folder_id: dir.id, ...overrides } : undefined;
    const request: RcFile = { fs: pinnedFs ?? remoteFs(dir.remote), remote: pinnedFs ? '' : path };
    function requireCurrent(message = FOLDER_CHANGED): void {
      if (!daemon.isCurrentClient(rc) || daemon.current().daemon.state !== 'running'
        || daemon.remoteInventoryEpoch() !== epoch || (remote && daemon.remoteConfigIdentity(dir.remote)) !== config) {
        throw new Error(message);
      }
    }
    return { rc, request, path, id: dir.id, pinned: !!pinnedFs, provider, pinning, sessionId, showEncrypted: remote?.isCrypt ?? false, requireCurrent };
  }

  function entryFs({ parent, name }: EntryRef) {
    const leaf = entryName(name, daemon.current().daemon.hostPlatform);
    const directory = directoryFs(parent);
    return { ...directory, parentRequest: directory.request,
      request: { ...directory.request, remote: posix.join(directory.request.remote, leaf) } };
  }

  function entryPath({ parent, name }: EntryRef): string {
    const { hostPlatform } = daemon.current().daemon;
    return posix.join(remotePath(parent.path, true, hostPlatform), entryName(name, hostPlatform));
  }

  async function browse(dir: DirectoryRef, location = directoryFs(dir), signal?: AbortSignal): Promise<RemoteEntry[]> {
    const { rc, request, path, pinned, pinning, sessionId, showEncrypted, requireCurrent } = location;
    const entries = await rc.listAt(request, showEncrypted, signal).catch((error: unknown) => ({ error }));
    const failed = 'error' in entries;
    if (pinned && pinning && (!failed || !signal?.aborted)) {
      if (!failed) requireCurrent();
      const session = await readSession(rc);
      if (session === undefined || session !== await pinning.session) {
        pinning.ids.clear();
        pinning.session = Promise.resolve(undefined);
        requireCurrent();
        return browse(dir, directoryFs(dir), signal);
      }
    }
    if (failed) throw entries.error;
    requireCurrent();
    if (pinning && sessionId !== null && entries.some((entry) => entry.isDir && entry.id)) {
      // rclone appends a hash to the name when daemon flags or environment override backend options.
      const probe = pinning.session ??= (async () => {
        if (await readSession(rc) !== sessionId) return;
        const info = await rc.call('operations/fsinfo', { fs: remoteFs(dir.remote) }).catch(() => undefined);
        const after = await readSession(rc);
        return info?.Name === dir.remote && after === sessionId ? sessionId : undefined;
      })();
      const session = await probe;
      requireCurrent();
      if (session !== undefined && pinning.session === probe) {
        for (const entry of entries) if (entry.isDir && entry.id) pinning.ids.add(entry.id);
      }
    }
    return pinned ? entries.map((entry) => ({ ...entry, path: posix.join(path, entry.path) })) : entries;
  }

  async function resolvePath(
    base: DirectoryRef, typed: string,
    { refreshOnMiss = true, recheck }: { refreshOnMiss?: boolean; recheck?: () => Promise<unknown> } = {},
  ): Promise<ReturnType<typeof directoryFs>> {
    const { hostPlatform } = daemon.current().daemon;
    const path = remotePath(typed, true, hostPlatform);
    // Only providers with folder IDs need the walk; other backends address folders by path.
    if (!directoryFs(base).provider) return directoryFs({ remote: base.remote, path });
    const basePath = remotePath(base.path, true, hostPlatform);
    const underBase = !basePath || path === basePath || path.startsWith(`${basePath}/`);
    let dir = underBase ? base : { remote: base.remote, path: '' };
    const parts = path ? path.split('/').slice(underBase && basePath ? basePath.split('/').length : 0) : [];
    let location = directoryFs(dir);
    for (const [index, name] of parts.entries()) {
      const child = matchingEntry(await browse(dir, location), name, 'folder');
      if (!child) {
        if (refreshOnMiss && location.provider) {
          // Drive can still resolve a missing segment to a cached folder ID.
          if (recheck) await recheck();
          location.requireCurrent();
          await location.rc.call('fscache/clear');
          location.requireCurrent();
          return resolvePath(base, typed, { refreshOnMiss: false });
        }
        const remote = posix.join(location.request.remote, parts.slice(index).join('/'));
        return { ...location, request: { ...location.request, remote } };
      }
      dir = { remote: dir.remote, path: child.path, id: child.id };
      location = directoryFs(dir);
    }
    return location;
  }

  async function verifyPath(entry: EntryRef, path: string): Promise<void> {
    if (!directoryFs(entry.parent).provider) return;
    const location = await resolvePath({ remote: entry.parent.remote, path: '' }, path, { refreshOnMiss: false }).catch((error: unknown) => {
      emptyIfPathMissing(error);
      throw new Error(FOLDER_CHANGED);
    });
    if (location.path !== path || (entry.id ? location.id !== entry.id : location.provider)) throw new Error(FOLDER_CHANGED);
  }

  async function verifiedFile(entry: EntryRef): Promise<void> {
    const { rc, parentRequest, provider, requireCurrent } = entryFs(entry);
    if (!entry.id && !provider) return;
    const file = matchingEntry(await rc.listAt(parentRequest), entry.name, 'file');
    if (!entry.id || file?.id !== entry.id) throw new Error(FILE_CHANGED);
    requireCurrent(FILE_CHANGED);
  }

  return {
    browse: (dir: DirectoryRef, signal?: AbortSignal) => browse(dir, directoryFs(dir), signal),
    directoryFs, entryFs, entryPath, resolvePath, verifyPath, verifiedFile,
    async mkdir(base: DirectoryRef, path: string, recheck?: () => Promise<unknown>): Promise<void> {
      path = remotePath(path, false, daemon.current().daemon.hostPlatform);
      const { rc, request, requireCurrent } = await resolvePath(base, path, { recheck });
      if (recheck) await recheck();
      requireCurrent();
      await rc.call('operations/mkdir', request);
    },
    async deleteFile(entry: EntryRef, recheck?: () => Promise<unknown>): Promise<void> {
      const { rc, request, requireCurrent } = entryFs(entry);
      await verifiedFile(entry);
      if (recheck) await recheck();
      requireCurrent();
      await rc.call('operations/deletefile', request);
    },
    async purge(entry: EntryRef, recheck?: () => Promise<unknown>): Promise<void> {
      const { rc, request, parentRequest, provider, requireCurrent } = entryFs(entry);
      if (entry.id || provider) {
        const folder = matchingEntry(await rc.listAt(parentRequest), entry.name, 'folder');
        requireCurrent();
        if (!entry.id || folder?.id !== entry.id) throw new Error(FOLDER_CHANGED);
      }
      if (recheck) await recheck();
      requireCurrent();
      await rc.call('operations/purge', request);
    },
  };
}
