import { ipcMain, shell } from 'electron';
import { isAbsolute } from 'node:path';
import { appNotice } from '@shared/notice';
import type { startNotices } from './notifier';
import { INVOKE, SEND, type DesktopApi } from '@shared/ipc';
import { parseBuildInfo } from '@shared/buildInfo';
import type { DaemonScope } from '@shared/types';
import { setConfigPassword } from './configPassword';
import { moveDirectory, moveFile } from './fileMoves';
import type { openJobManager } from './jobManager';
import { supportsLaunchAtLogin } from './loginItem';
import type { openMountManager } from './mountManager';
import { nativeFiles } from './nativeFiles';
import { remotePath } from '@shared/remotePath';
import { resolveRclone } from './paths';
import { localVersion } from './prereqs';
import { describeFs, RcloneClient, remoteFs } from './rcloneClient';
import { managedPaths, requireSavedConfig, type RcloneSupervisor } from './rcloneSupervisor';
import type { RcloneAuth } from './rcloneAuth';
import { generateSecret, type openRemotes } from './remoteService';
import { getSettings, getSettingsProblem, readConfigPassword, updateSettings } from './settingsStore';
import { updates } from './updater';
import { isQuitting, mainWindow } from './window';

const INVENTORY_WRITES = new Set([
  'config/create', 'config/update', 'config/delete', 'mount/mount', 'mount/unmount', 'mount/unmountall',
]);
interface Services {
  sendNotice: ReturnType<typeof startNotices>['notify'];
  daemon: RcloneSupervisor;
  mounts: ReturnType<typeof openMountManager>;
  jobs: ReturnType<typeof openJobManager>;
  auth: RcloneAuth;
  remotes: ReturnType<typeof openRemotes>;
  current: () => Awaited<ReturnType<DesktopApi['refresh']>>;
  refresh: DesktopApi['refresh'];
  publish: () => void;
  publishIfChanged: () => void;
}

export function registerIpc({ daemon, mounts, jobs, auth, remotes, current, refresh, publish, publishIfChanged, sendNotice }: Services): void {
  const browserPath = (path: unknown, allowRoot = false) => remotePath(path, allowRoot, daemon.current().daemon.hostPlatform);
  const isMain = (sender: Electron.WebContents) => sender === mainWindow()?.webContents;
  const invoke = <K extends keyof typeof INVOKE>(method: K, handler: DesktopApi[K]) => {
    ipcMain.handle(INVOKE[method], (event, ...args: Parameters<DesktopApi[K]>) => {
      if (!isMain(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid app window.');
      if (isQuitting()) throw new Error('The app is shutting down.');
      return (handler as (...args: Parameters<DesktopApi[K]>) => unknown)(...args);
    });
  };
  const scoped = <Args extends unknown[], T>(
    handler: (scope: DaemonScope & { recheck: () => Promise<DaemonScope> }, ...args: Args) => Promise<T>,
  ) => async (scope: DaemonScope, ...args: Args) => {
    const recheck = () => daemon.requireScope(scope);
    return handler({ ...await recheck(), recheck }, ...args);
  };
  const saveProfile = <Draft extends { id?: string }, T>(save: (draft: Draft, configId?: string) => Promise<T>) =>
    async (scope: DaemonScope | null, draft: Draft) =>
      save(draft, draft?.id === undefined ? requireSavedConfig(await daemon.requireScope(scope)) : undefined);
  const send = (method: keyof typeof SEND, handler: (win: Electron.BrowserWindow) => void) => {
    ipcMain.on(SEND[method], (event) => {
      const win = mainWindow();
      if (win && isMain(event.sender) && event.senderFrame === event.sender.mainFrame) handler(win);
    });
  };
  const mutate = <Args extends unknown[], T>(
    action: (...args: Args) => T | Promise<T>, refresh: () => Promise<void>,
  ) => async (...args: Args): Promise<T> => {
    const reconcile = async () => {
      try {
        await refresh();
      } finally {
        publishIfChanged();
      }
    };
    let value: T;
    try {
      value = await action(...args);
    } catch (error) {
      const request = RcloneClient.failedRequest(error);
      if (request && INVENTORY_WRITES.has(request.method) && daemon.isCurrentClient(request.client)) {
        await reconcile().catch(() => { /* Preserve the write error if reconciliation also fails. */ });
      }
      throw error;
    }
    await reconcile();
    return value;
  };
  const refreshRemotes = async () => {
    daemon.invalidateRemoteInventory();
    await daemon.refreshInventory();
  };
  invoke('initialize', () => Promise.resolve({
    settings: getSettings(), build: parseBuildInfo(__APP_VERSION__, __APP_BUILD__),
    snapshot: current(), settingsProblem: getSettingsProblem(), launchAtLoginSupported: supportsLaunchAtLogin(), maximized: mainWindow()?.isMaximized() ?? false,
  }));
  invoke('refresh', refresh);
  invoke('updateGeneral', (patch) => Promise.resolve(updateSettings({ general: { ...getSettings().general, ...patch } })));
  invoke('updateNotifications', (patch) => Promise.resolve(updateSettings({ notifications: { ...getSettings().notifications, ...patch } })));
  invoke('updateUpdates', (patch) => Promise.resolve(updateSettings({ updates: { ...getSettings().updates, ...patch } })));
  invoke('updateStatus', () => Promise.resolve(updates.status()));
  invoke('checkForUpdates', () => updates.check());
  invoke('downloadUpdate', () => updates.download());
  // Quitting stops the daemon (before-quit) before the update replaces its files.
  invoke('installUpdate', () => { updates.quitAndInstall(); return Promise.resolve(); });
  invoke('noticePreview', () => {
    sendNotice(appNotice('preview', { title: 'Test notification', body: 'Notifications are ready for drive and transfer updates.' }));
    return Promise.resolve();
  });
  invoke('updateDaemon', async (patch) => {
    const config = { ...getSettings().daemon, ...patch };
    if (config.endpoint) new RcloneClient(config.endpoint);
    for (const path of [config.binaryPath, config.configPath, config.defaultCacheDir]) {
      if (path && (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0'))) throw new Error('Use an absolute path.');
    }
    if (patch.binaryPath && !await localVersion(resolveRclone(patch.binaryPath).binaryPath)) {
      throw new Error('The custom path does not point to an executable rclone binary.');
    }
    if (isQuitting()) throw new Error('The app is shutting down.');
    const settings = updateSettings({ daemon: { ...getSettings().daemon, ...patch } });
    if (patch.binaryPath !== undefined || patch.configPath !== undefined) await refresh();
    return settings;
  });
  invoke('startDaemon', daemon.start);
  invoke('stopDaemon', daemon.stop);
  invoke('restartDaemon', daemon.restart);
  invoke('bandwidthLimit', async (rate) => {
    if (rate !== undefined && (typeof rate !== 'string' || !rate.trim())) throw new Error('Enter an rclone bandwidth rate.');
    const settingsProblem = getSettingsProblem();
    if (rate !== undefined && daemon.current().daemon.mode === 'managed' && settingsProblem) throw new Error(settingsProblem);
    const value = await daemon.bandwidthLimit(rate);
    if (rate !== undefined) {
      if (daemon.current().daemon.mode === 'managed') updateSettings({ daemon: { ...getSettings().daemon, bwLimit: rate } });
      await daemon.refreshTelemetry();
      publish();
    }
    return value;
  });
  invoke('completedTransfers', () => {
    const { daemon: status, mounts } = daemon.current();
    return daemon.client().transferred(status.hostPlatform, mounts);
  });
  invoke('resetStats', async () => { await daemon.resetStats(); publish(); });
  invoke('remoteEditor', remotes.remoteEditor);
  invoke('createRemote', mutate(remotes.createRemote, refreshRemotes));
  invoke('updateRemote', mutate(remotes.updateRemote, refreshRemotes));
  invoke('continueRemoteConfig', mutate(remotes.continueRemoteConfig, refreshRemotes));
  invoke('deleteRemote', mutate(remotes.deleteRemote, refreshRemotes));
  invoke('testRemote', remotes.testRemote);
  invoke('createCryptRemote', mutate(remotes.createCryptRemote, refreshRemotes));
  invoke('generateSecret', (bits) => Promise.resolve(generateSecret(bits)));
  invoke('setConfigPassword', (password) => setConfigPassword(daemon, password));
  invoke('hasConfigPassword', async () => await readConfigPassword(managedPaths().configPath) !== null);
  invoke('startAuth', async (draft) => {
    const binary = daemon.current().daemon.binaryPath;
    if (!binary) throw new Error('The rclone executable could not be found.');
    const config = await remotes.authorization(draft);
    if (isQuitting()) throw new Error('The app is shutting down.');
    return auth.start(binary, config);
  });
  invoke('authStatus', (id) => Promise.resolve(auth.status(id)));
  invoke('openAuth', (id) => shell.openExternal(auth.openUrl(id)));
  invoke('cancelAuth', auth.cancel);
  invoke('listMountProfiles', () => Promise.resolve(mounts.list()));
  invoke('saveMountProfile', mutate(saveProfile(mounts.save), daemon.refreshMounts));
  invoke('deleteMountProfile', mutate(mounts.delete, daemon.refreshMounts));
  invoke('bindProfile', mutate(scoped(async (identity, kind: 'mount' | 'job', id: string) => {
    const configId = requireSavedConfig(identity);
    if (kind === 'mount') mounts.bind(id, configId);
    else if (kind === 'job') jobs.bind(id, configId);
    else throw new Error('Unknown profile type.');
  }), daemon.refreshMounts));
  invoke('mountProfile', mutate(scoped(({ recheck }, id: string) => mounts.mountProfile(id, recheck)), daemon.refreshMounts));
  invoke('unmount', mutate(scoped(({ recheck }, id: string) => mounts.unmount(id, recheck)), daemon.refreshMounts));
  invoke('unmountAll', mutate(scoped(({ recheck }) => mounts.unmountAll(recheck)), daemon.refreshMounts));
  invoke('revealMount', mounts.revealMount);
  invoke('mountTypes', () => daemon.client().mountTypes());
  invoke('listVfs', async () => {
    const windows = daemon.current().daemon.hostPlatform === 'win32';
    return ((await daemon.client().call('vfs/list')).vfses ?? []).map((fs) => describeFs(fs, windows).display);
  });
  invoke('vfsStats', async (remote, path = '') => {
    const { inUse, metadataCache } = await daemon.forRemote(remote).call('vfs/stats', { fs: remoteFs(remote, browserPath(path, true)) });
    return { inUse, files: metadataCache.files, dirs: metadataCache.dirs };
  });
  invoke('vfsRefresh', scoped(async (_, remote: string, path = '', dir?: string, recursive = false) => {
    await daemon.forRemote(remote).refreshVfs(
      remoteFs(remote, browserPath(path, true)), dir === undefined ? '' : browserPath(dir, true), recursive,
    );
  }));
  invoke('vfsForget', scoped(async (_, remote: string, path = '', dir?: string) => {
    await daemon.forRemote(remote).call('vfs/forget', { fs: remoteFs(remote, browserPath(path, true)), ...(dir === undefined ? {} : { dir: browserPath(dir, true) }) });
  }));
  invoke('listJobs', () => Promise.resolve(jobs.list()));
  invoke('saveJob', saveProfile(jobs.save));
  invoke('deleteJob', (id) => Promise.resolve(jobs.delete(id)));
  invoke('runJob', scoped((identity, id: string, options?: Parameters<typeof jobs.runJob>[1]) => jobs.runJob(id, options, identity)));
  invoke('stopJob', scoped((_, runId: string) => jobs.stopJob(runId)));
  const browseRequests = new Map<string, AbortController>();
  invoke('browse', async (remote, path, requestId) => {
    const rc = daemon.forRemote(remote);
    const isCrypt = daemon.current().remotes.some((item) => item.name === remote && item.isCrypt);
    const list = (signal?: AbortSignal) => rc.list(remote, browserPath(path, true), isCrypt, signal);
    if (typeof requestId !== 'string') return list();
    const controller = new AbortController();
    browseRequests.set(requestId, controller);
    try {
      return await list(controller.signal);
    } finally {
      browseRequests.delete(requestId);
    }
  });
  invoke('cancelBrowse', async (requestId) => {
    browseRequests.get(requestId)?.abort();
    browseRequests.delete(requestId);
  });
  invoke('quota', (remote) => daemon.forRemote(remote).quota(remote));
  invoke('stat', (remote, path) => daemon.forRemote(remote).stat(remote, browserPath(path, true)));
  for (const [method, command] of [['mkdir', 'operations/mkdir'], ['deleteFile', 'operations/deletefile'], ['purge', 'operations/purge']] as const) {
    invoke(method, scoped(async (_, remote: string, path: string) => {
      await daemon.forRemote(remote).call(command, { fs: remoteFs(remote), remote: browserPath(path) });
    }));
  }
  invoke('copyFile', scoped(async (_, src: string, srcPath: string, dst: string, dstPath: string) => {
    const rc = daemon.forRemote(src);
    daemon.forRemote(dst);
    await rc.call('operations/copyfile', {
      srcFs: remoteFs(src), srcRemote: browserPath(srcPath), dstFs: remoteFs(dst), dstRemote: browserPath(dstPath),
    });
  }));
  invoke('moveFile', scoped(({ recheck }, src: string, srcPath: string, dst: string, dstPath: string) =>
    moveFile(daemon, src, srcPath, dst, dstPath, recheck)));
  invoke('moveDirectory', scoped(({ recheck }, remote: string, source: string, destination: string) =>
    moveDirectory(daemon, remote, source, destination, recheck)));
  const native = nativeFiles(daemon);
  invoke('uploadFiles', scoped(({ recheck }, remote: string, path: string) => native.uploadFiles(remote, path, recheck)));
  invoke('downloadFile', scoped(({ recheck }, remote: string, path: string, name?: string) => native.downloadFile(remote, path, name, recheck)));
  for (const method of ['pickDirectory', 'pickRcloneBinary', 'openExternal', 'openPath'] as const) {
    invoke(method, native[method]);
  }
  send('minimize', (win) => win.minimize());
  send('toggleMaximize', (win) => { if (win.isMaximized()) win.unmaximize(); else win.maximize(); });
  send('closeWindow', (win) => win.close());
}
