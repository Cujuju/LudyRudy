import { dialog, shell } from 'electron';
import { basename, dirname, isAbsolute, posix } from 'node:path';
import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { UploadResult } from '@shared/ipc';
import { remotePath } from '@shared/remotePath';
import type { RemoteEntry } from '@shared/types';
import { errorMessage, managedPaths, type RcloneSupervisor } from './rcloneSupervisor';
import { emptyIfPathMissing, NO_CLOBBER, REPLACE_EXISTING, remoteFs } from './rcloneClient';
import { pathKey } from './fileMoves';
import { profileFile } from './paths';
import { mainWindow } from './window';

const MAX_LISTED_NAMES = 10;

async function withDialogFocus<T>(open: (parent: ReturnType<typeof mainWindow>) => Promise<T>): Promise<T> {
  const parent = mainWindow();
  try {
    return await open(parent);
  } finally {
    if (parent && !parent.isDestroyed()) {
      parent.focus();
      parent.webContents.focus();
    }
  }
}

function openDialog(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  if (process.platform === 'win32') options.properties = [...(options.properties ?? []), 'dontAddToRecent'];
  return withDialogFocus((parent) => parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
}

async function directoryDialogPath(defaultPath?: string): Promise<string> {
  if (typeof defaultPath === 'string' && isAbsolute(defaultPath) && !/^[/\\]{2}/.test(defaultPath)) {
    let path = defaultPath;
    while (true) {
      if ((await stat(path).catch(() => null))?.isDirectory()) return path;
      const parent = dirname(path);
      if (parent === path) break;
      path = parent;
    }
  }
  return homedir();
}

export function nativeFiles(daemon: RcloneSupervisor) {
  function localTransfer(remote: string) {
    if (daemon.current().daemon.mode !== 'managed') throw new Error('Native file transfers require the managed daemon.');
    return daemon.forRemote(remote);
  }

  return {
    async pickDirectory(defaultPath?: string): Promise<string | null> {
      const { filePaths, canceled } = await openDialog({
        properties: ['openDirectory', 'createDirectory'], defaultPath: await directoryDialogPath(defaultPath),
      });
      return canceled ? null : filePaths[0] ?? null;
    },
    async pickRcloneBinary(): Promise<string | null> {
      const { filePaths, canceled } = await openDialog({
        properties: ['openFile'], ...(process.platform === 'win32' ? { filters: [{ name: 'Executable', extensions: ['exe'] }] } : {}),
      });
      return canceled ? null : filePaths[0] ?? null;
    },
    async uploadFiles(remote: string, directory: string, recheck?: () => Promise<unknown>): Promise<UploadResult> {
      const path = remotePath(directory, true, daemon.current().daemon.hostPlatform);
      const rc = localTransfer(remote);
      const { filePaths, canceled } = await openDialog({ properties: ['openFile', 'multiSelections'] });
      const uploaded: string[] = [];
      if (canceled) return { uploaded };
      if (rc !== localTransfer(remote)) throw new Error('The rclone daemon changed while choosing files.');
      const { caseInsensitive } = await rc.fsFeatures(remote);
      const entries = await rc.list(remote, path).catch(emptyIfPathMissing);
      const nameKey = (name: string) => pathKey(name, caseInsensitive);
      const entriesByKey = new Map<string, RemoteEntry[]>();
      for (const entry of entries) {
        const key = nameKey(entry.name);
        const matches = entriesByKey.get(key);
        if (matches) matches.push(entry);
        else entriesByKey.set(key, [entry]);
      }
      const selectedKeys = new Set<string>();
      const selection = filePaths.map((file) => {
        const name = basename(file);
        const key = nameKey(name);
        const repeat = selectedKeys.has(key);
        selectedKeys.add(key);
        return { file, name, repeat, matches: entriesByKey.get(key) };
      });
      const affected = selection.filter(({ repeat, matches }) => repeat || matches);
      let replace = false;
      if (affected.length) {
        const canReplace = affected.every(({ repeat, matches }) => !repeat && matches?.length === 1 && matches[0]?.isDir === false);
        const buttons = canReplace ? ['Keep both', 'Replace', 'Cancel'] : ['Keep both', 'Cancel'];
        // Name the existing file when its spelling differs, since Replace writes to that exact entry.
        const affectedNames = [...new Set(affected.map(({ name, matches }) =>
          matches?.length === 1 && matches[0]?.name !== name ? `${name} (existing: ${matches[0]?.name})` : name))];
        const detail = affectedNames.slice(0, MAX_LISTED_NAMES);
        if (affectedNames.length > MAX_LISTED_NAMES) detail.push(`and ${affectedNames.length - MAX_LISTED_NAMES} more`);
        const options: Electron.MessageBoxOptions = {
          type: 'warning', noLink: true, buttons,
          defaultId: buttons.indexOf('Keep both'), cancelId: buttons.indexOf('Cancel'),
          message: 'Some selected files have conflicting names.', detail: detail.join('\n'),
        };
        const { response } = await withDialogFocus((parent) =>
          parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
        if (buttons[response] === 'Cancel') return { uploaded };
        if (rc !== localTransfer(remote)) throw new Error('The rclone daemon changed while resolving upload conflicts.');
        replace = buttons[response] === 'Replace';
      }
      // Reserve the names kept by first occurrences before choosing any suffixes.
      const occupied = new Set([...entriesByKey.keys(), ...selectedKeys]);
      for (const [index, { file, name, repeat, matches }] of selection.entries()) {
        const replacement = replace ? matches?.[0] : undefined;
        let destination = replacement?.name ?? name;
        if (!replace && (repeat || matches)) {
          const extension = posix.extname(name);
          const stem = posix.basename(name, extension);
          for (let suffix = 1; occupied.has(nameKey(destination)); suffix++) {
            destination = `${stem} (${suffix})${extension}`;
          }
          occupied.add(nameKey(destination));
        }
        try {
          if (recheck) await recheck();
          if (rc !== localTransfer(remote)) throw new Error('The rclone daemon changed during upload.');
          await rc.call('operations/copyfile', {
            srcFs: dirname(file), srcRemote: name, dstFs: remoteFs(remote), dstRemote: posix.join(path, destination),
            _config: replacement ? REPLACE_EXISTING : NO_CLOBBER,
          });
          uploaded.push(destination);
        } catch (error) {
          return {
            uploaded, skipped: selection.slice(index + 1).map(({ name }) => name),
            failure: { file: name, message: errorMessage(error) },
          };
        }
      }
      return { uploaded };
    },
    async downloadFile(remote: string, source: string, suggestedName?: string, recheck?: () => Promise<unknown>): Promise<boolean> {
      const path = remotePath(source, false, daemon.current().daemon.hostPlatform);
      const rc = localTransfer(remote);
      const fallback = posix.basename(path);
      const suggested = basename(suggestedName || fallback);
      const clean = (value: string) => process.platform === 'win32'
        ? value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '') : value.replace(/\0/g, '');
      const defaultPath = [clean(suggested), clean(fallback)].find((value) => value && !['.', '..'].includes(value));
      const options = { defaultPath };
      const { filePath, canceled } = await withDialogFocus((parent) =>
        parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options));
      if (canceled || !filePath) return false;
      if (recheck) await recheck();
      if (rc !== localTransfer(remote)) throw new Error('The rclone daemon changed while choosing where to save the file.');
      await rc.call('operations/copyfile', { srcFs: remoteFs(remote), srcRemote: path, dstFs: dirname(filePath), dstRemote: basename(filePath) });
      return true;
    },
    async openExternal(value: string): Promise<void> {
      const url = typeof value === 'string' ? URL.parse(value) : null;
      if (url?.protocol !== 'https:' || url.username || url.password) throw new Error('Only HTTPS links are allowed.');
      await shell.openExternal(url.href);
    },
    async openPath(kind: 'config' | 'cache' | 'data'): Promise<void> {
      const { configPath, cacheDir } = managedPaths();
      const paths = { config: dirname(configPath), cache: cacheDir, data: profileFile('') };
      if (!Object.hasOwn(paths, kind)) throw new Error('Unknown application directory.');
      const path = paths[kind];
      await mkdir(path, { recursive: true });
      if (await shell.openPath(path)) throw new Error('Could not open the application directory.');
    },
  };
}
