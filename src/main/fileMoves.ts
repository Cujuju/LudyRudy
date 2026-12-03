import { posix } from 'node:path';
import { parentRemotePath, remotePath } from '@shared/remotePath';
import type { EntryRef, RemoteEntry } from '@shared/types';
import type { openDirectories } from './directories';
import {
  emptyIfPathMissing, NO_CLOBBER, NO_CLOBBER_ACROSS_CONFIGS, RcloneHttpError, RcloneUnavailableError, remoteFs, type RcloneClient,
} from './rcloneClient';
import type { RcloneSupervisor } from './rcloneSupervisor';

const DAEMON_CHANGED = 'The rclone daemon changed during move setup.';
const CHECK_FOLDERS = 'Check both folders before retrying.';
const FILE_UNCONFIRMED = 'Could not confirm whether the move completed. Check both paths before retrying.';
const FOLDER_UNCONFIRMED = `Could not confirm whether the folder move completed. ${CHECK_FOLDERS}`;
const PROGRESS_UNCONFIRMED = `Some files may have moved. ${CHECK_FOLDERS}`;
const GATEWAY_UNCONFIRMED_STATUSES = new Set([502, 504]);

type Directories = ReturnType<typeof openDirectories>;
type Recheck = () => Promise<unknown>;

export function fileMoves(daemon: RcloneSupervisor, directories: Directories) {
  return {
    moveFile: (entry: EntryRef, destination: string, recheck?: Recheck) => moveFile(daemon, directories, entry, destination, recheck),
    moveDirectory: (entry: EntryRef, destination: string, recheck?: Recheck) => moveDirectory(daemon, directories, entry, destination, recheck),
  };
}

export function pathKey(path: string, caseInsensitive: boolean): string {
  const normalized = path.normalize('NFC');
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

const samePath = (from: string, to: string, caseInsensitive: boolean) =>
  pathKey(from, caseInsensitive) === pathKey(to, caseInsensitive);

function overlapsTree(from: string, to: string, caseInsensitive: boolean): boolean {
  const source = pathKey(from, caseInsensitive);
  const destination = pathKey(to, caseInsensitive);
  return source.startsWith(`${destination}/`) || destination.startsWith(`${source}/`);
}

function rejectAlias(from: string, to: string, caseInsensitive: boolean): void {
  if (from !== to && samePath(from, to, caseInsensitive)) {
    throw new Error('The destination is an equivalent spelling of the source path on this remote.');
  }
}

function moveOutcomeUnknown(error: unknown): boolean {
  return error instanceof RcloneUnavailableError
    || (error instanceof RcloneHttpError && GATEWAY_UNCONFIRMED_STATUSES.has(error.status))
    || (error instanceof Error && error.message.endsWith(' timed out.'));
}

async function moveFile(
  daemon: RcloneSupervisor, directories: Directories, entry: EntryRef, destination: string, recheck?: Recheck,
): Promise<void> {
  const platform = daemon.current().daemon.hostPlatform;
  const from = directories.entryPath(entry);
  const to = remotePath(destination, false, platform);
  const { rc, request: source, requireCurrent } = directories.entryFs(entry);
  if (from === to) return;
  const { caseInsensitive } = await rc.fsFeatures(entry.parent.remote);
  rejectAlias(from, to, caseInsensitive);
  const { request: parent, provider } = await directories.resolvePath(entry.parent, parentRemotePath(to), { recheck });
  const target = { fs: parent.fs, remote: posix.join(parent.remote, posix.basename(to)) };
  // Drive stat checks the live parent listing. Listing the target can use a stale folder ID.
  await rc.requireMissingDestination(target, provider ? 'skip' : 'nonempty');

  const acrossConfigs = typeof source.fs === 'string' || typeof target.fs === 'string'
    ? source.fs !== target.fs
    : source.fs.root_folder_id !== target.fs.root_folder_id;

  // Destination lookups can re-cache a path-addressed source parent, so verify the source last.
  await directories.verifiedFile(entry);
  if (recheck) await recheck();
  requireCurrent(DAEMON_CHANGED);
  // A backend without conditional writes can overwrite a file created after rclone checks the destination.
  try {
    await rc.call('operations/movefile', {
      srcFs: source.fs, srcRemote: source.remote, dstFs: target.fs, dstRemote: target.remote,
      _config: acrossConfigs ? NO_CLOBBER_ACROSS_CONFIGS : NO_CLOBBER,
    });
  } catch (error) {
    if (!moveOutcomeUnknown(error)) throw error;
    throw new Error(FILE_UNCONFIRMED, { cause: error });
  }

  const entries = await rc.listAt(parent).catch(emptyIfPathMissing)
    .catch((error: unknown) => { throw new Error(FILE_UNCONFIRMED, { cause: error }); });
  if (entries.some((entry) => entry.isDir && entry.path === target.remote)) {
    throw new Error('The destination already existed as a folder; both the moved file and folder now exist at the destination. Check both paths.');
  }
}

function relativeKey(entry: RemoteEntry, root: string, caseInsensitive: boolean): string {
  const path = pathKey(entry.path, caseInsensitive).slice(pathKey(root, caseInsensitive).length + 1);
  return entry.isDir ? `${path}/` : path;
}

async function folderProgress(
  rc: RcloneClient, remote: string, from: string, to: string, files: Set<string>, caseInsensitive: boolean,
): Promise<{ progress: string; overlap?: boolean }> {
  const paths = async (root: string) => new Set(
    (await rc.listRecursive(remote, root).catch(emptyIfPathMissing))
      .map((entry) => relativeKey(entry, root, caseInsensitive)),
  );
  const sourcePaths = await paths(from);
  const destinationPaths = await paths(to).catch(() => undefined);
  const overlap = destinationPaths && [...sourcePaths].some((path) => {
    if (files.has(path) && (destinationPaths.has(path) || destinationPaths.has(`${path}/`))) return true;
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      if (destinationPaths.has(path.slice(0, end))) return true;
    }
    return false;
  });
  const absent = [...files].filter((file) => !sourcePaths.has(file));
  if (!absent.length) return { progress: 'No files were moved.', overlap };
  const moved = absent.filter((file) => destinationPaths?.has(file)).length;
  if (moved !== absent.length) return { progress: PROGRESS_UNCONFIRMED, overlap };
  return { progress: `Moved ${moved} of ${files.size} files; ${files.size - moved} remain in the source folder. ${CHECK_FOLDERS}`, overlap };
}

async function moveDirectory(
  daemon: RcloneSupervisor, directories: Directories, entry: EntryRef, destination: string, recheck?: Recheck,
): Promise<void> {
  const { remote } = entry.parent;
  const root = { remote, path: '' };
  const { rc, requireCurrent, provider } = directories.directoryFs(root);
  const platform = daemon.current().daemon.hostPlatform;
  const from = directories.entryPath(entry);
  const to = remotePath(destination, false, platform);
  if (from === to) return;
  const { caseInsensitive } = await rc.fsFeatures(remote);
  rejectAlias(from, to, caseInsensitive);
  if (overlapsTree(from, to, caseInsensitive)) throw new Error('Choose a destination outside the source tree.');
  if (recheck) await recheck();
  requireCurrent(DAEMON_CHANGED);
  if (provider) await rc.call('fscache/clear');
  requireCurrent(DAEMON_CHANGED);
  await directories.verifyPath(entry, from);
  const { request: parent } = await directories.resolvePath(root, parentRemotePath(to), { refreshOnMiss: false });
  const target = { fs: parent.fs, remote: posix.join(parent.remote, posix.basename(to)) };
  // A live listing detects Drive folder shortcuts that stat misses.
  await rc.requireMissingDestination(target, provider ? 'any' : 'nonempty');
  const sourceEntries = await rc.listRecursive(remote, from);
  if (recheck) await recheck();
  requireCurrent(DAEMON_CHANGED);

  // Not atomic: per-file moves can partially complete. Server-side folder moves (e.g. WebDAV MOVE with Overwrite) can replace entries created after preflight.
  try {
    await rc.call('sync/move', {
      srcFs: remoteFs(remote, from), dstFs: remoteFs(remote, to),
      createEmptySrcDirs: true, deleteEmptySrcDirs: true, _config: NO_CLOBBER,
    });
  } catch (error) {
    if (moveOutcomeUnknown(error)) throw new Error(FOLDER_UNCONFIRMED, { cause: error });
    const files = new Set(sourceEntries.filter((entry) => !entry.isDir).map((entry) => relativeKey(entry, from, caseInsensitive)));
    const { progress, overlap } = await folderProgress(rc, remote, from, to, files, caseInsensitive)
      .catch(() => ({ progress: PROGRESS_UNCONFIRMED, overlap: false }));
    const message = error instanceof Error ? error.message : 'The move failed.';
    const detail = overlap && message !== 'The destination already exists.'
      ? ' The destination contains paths that are still present in the source folder.' : '';
    throw new Error(`${message}${detail} ${progress}`, { cause: error });
  }

  const snapshot = new Set(sourceEntries.map((entry) => relativeKey(entry, from, caseInsensitive)));
  const unconfirmed = (error: unknown): never => { throw new Error(FOLDER_UNCONFIRMED, { cause: error }); };
  const destinationEntries = await rc.listRecursive(remote, to).catch(unconfirmed);
  if (destinationEntries.some((entry) => !snapshot.has(relativeKey(entry, to, caseInsensitive)))) {
    throw new Error('The destination contains entries that were not in the source folder when the move started. Check both folders.');
  }
  if (await rc.stat(remote, from).catch(unconfirmed)) {
    throw new Error('The folder moved, but the source folder still exists. Check both folders.');
  }
}
