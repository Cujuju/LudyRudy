import type { BuildInfo } from './buildInfo';
import type { AppSettings } from './settings';
import type { HourCycle } from './timeFormat';
import type { ActiveMount, AuthSession, CompletedTransfer, CryptDraft, DaemonScope, DaemonStatus, DirectoryRef, EntryRef, MountProfile, RemoteAuthDraft, RemoteConfigResult, RemoteDraft, RemoteEditorData, SyncJob, SyncJobRun, LogLine, PrereqStatus, RemoteEntry, RemoteQuota, RemoteRootFeatures, RemoteSummary, TransferStats, UpdateStatus } from './types';

export const NOTICE_OVERLAY_ARG = '--ludyrudy-notice-overlay';

export type DataSource = 'remotes' | 'mounts' | 'stats' | 'bandwidth';

export interface AppSnapshot {
  daemon: DaemonStatus;
  prereqs: PrereqStatus;
  remotes: RemoteSummary[];
  remoteRevision: number;
  mounts: ActiveMount[];
  stats: TransferStats | null;
  logs: LogLine[];
  stale: Partial<Record<DataSource, string>>;
  jobRuns: SyncJobRun[];
}

export interface UploadResult {
  uploaded: string[];
  skipped?: string[];
  failure?: { file: string; message: string };
}

export interface DesktopApi {
  platform: string;
  arch: string;
  hourCycle: HourCycle;
  noticeOverlaySupported: boolean;
  initialize(): Promise<{ settings: AppSettings; build: BuildInfo; snapshot: AppSnapshot; settingsProblem: string | null; launchAtLoginSupported: boolean; maximized: boolean }>;
  refresh(): Promise<AppSnapshot>;
  updateGeneral(patch: Partial<AppSettings['general']>): Promise<AppSettings>;
  updateNotifications(patch: Partial<AppSettings['notifications']>): Promise<AppSettings>;
  updateUpdates(patch: Partial<AppSettings['updates']>): Promise<AppSettings>;
  updateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  noticePreview(): Promise<void>;
  updateDaemon(patch: Partial<AppSettings['daemon']>): Promise<AppSettings>;
  updateRclone(): Promise<void>;
  startDaemon(): Promise<void>;
  stopDaemon(): Promise<void>;
  restartDaemon(): Promise<void>;
  bandwidthLimit(rate?: string): Promise<string>;
  completedTransfers(): Promise<CompletedTransfer[]>;
  resetStats(): Promise<void>;
  remoteEditor(remote?: Pick<RemoteSummary, 'name' | 'type'>): Promise<RemoteEditorData>;
  remoteFeatures(scope: DaemonScope, remote: string): Promise<RemoteRootFeatures>;
  createRemote(draft: RemoteDraft): Promise<RemoteConfigResult>;
  updateRemote(draft: RemoteDraft): Promise<RemoteConfigResult>;
  continueRemoteConfig(id: string, answer: boolean): Promise<RemoteConfigResult>;
  deleteRemote(name: string): Promise<void>;
  testRemote(name: string): Promise<void>;
  createCryptRemote(draft: CryptDraft): Promise<RemoteConfigResult>;
  generateSecret(bits?: number): Promise<string>;
  setConfigPassword(password: string | null): Promise<void>;
  hasConfigPassword(): Promise<boolean>;
  startAuth(draft: RemoteAuthDraft): Promise<AuthSession>;
  authStatus(sessionId: string): Promise<AuthSession | null>;
  openAuth(sessionId: string): Promise<void>;
  cancelAuth(sessionId: string): Promise<void>;
  listMountProfiles(): Promise<MountProfile[]>;
  saveMountProfile(scope: DaemonScope | null, draft: Omit<MountProfile, 'id' | 'configId' | 'vfsCacheMode'> & Partial<Pick<MountProfile, 'id' | 'vfsCacheMode'>>): Promise<MountProfile>;
  bindProfile(scope: DaemonScope, kind: 'mount' | 'job', id: string): Promise<void>;
  deleteMountProfile(id: string): Promise<void>;
  mountProfile(scope: DaemonScope, id: string): Promise<string>;
  unmount(scope: DaemonScope, mountId: string): Promise<void>;
  unmountAll(scope: DaemonScope): Promise<void>;
  revealMount(mountId: string): Promise<void>;
  mountTypes(): Promise<string[]>;
  listVfs(): Promise<string[]>;
  vfsStats(remote: string, path?: string): Promise<{ inUse: number; files: number; dirs: number }>;
  vfsRefresh(scope: DaemonScope, remote: string, path?: string, dir?: string, recursive?: boolean): Promise<void>;
  vfsForget(scope: DaemonScope, remote: string, path?: string, dir?: string): Promise<void>;
  listJobs(): Promise<SyncJob[]>;
  saveJob(scope: DaemonScope | null, draft: Omit<SyncJob, 'id' | 'configId'> & { id?: string }): Promise<SyncJob>;
  deleteJob(id: string): Promise<void>;
  runJob(scope: DaemonScope, id: string, options?: { dryRun?: boolean }): Promise<SyncJobRun>;
  stopJob(scope: DaemonScope, runId: string): Promise<void>;
  mkdir(scope: DaemonScope, base: DirectoryRef, path: string): Promise<void>;
  deleteFile(scope: DaemonScope, entry: EntryRef): Promise<void>;
  purge(scope: DaemonScope, entry: EntryRef): Promise<void>;
  moveFile(scope: DaemonScope, entry: EntryRef, destination: string): Promise<void>;
  moveDirectory(scope: DaemonScope, entry: EntryRef, destination: string): Promise<void>;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  unusedDriveLetters(): Promise<string[]>;
  pickRcloneBinary(): Promise<string | null>;
  uploadFiles(scope: DaemonScope, dir: DirectoryRef): Promise<UploadResult>;
  downloadFile(scope: DaemonScope, entry: EntryRef, suggestedName?: string): Promise<boolean>;
  openExternal(url: string): Promise<void>;
  openPath(kind: 'config' | 'cache' | 'data'): Promise<void>;
  browse(dir: DirectoryRef, requestId?: string): Promise<RemoteEntry[]>;
  cancelBrowse(requestId: string): Promise<void>;
  quota(remote: string): Promise<RemoteQuota>;
  minimize(): void;
  toggleMaximize(): void;
  closeWindow(): void;
  onLog(cb: (entry: LogLine) => void): () => void;
  onAuth(cb: (session: AuthSession) => void): () => void;
  onSnapshot(cb: (snapshot: AppSnapshot) => void): () => void;
  onSettings(cb: (settings: AppSettings) => void): () => void;
  onMaximized(cb: (maximized: boolean) => void): () => void;
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void;
  onOpenSettings(cb: (section: string) => void): () => void;
}

type Methods = Exclude<keyof DesktopApi, 'platform' | 'arch' | 'hourCycle' | 'noticeOverlaySupported'>;
type Invoke = { [K in Methods]: ReturnType<DesktopApi[K]> extends Promise<unknown> ? K : never }[Methods];
type Send = { [K in Methods]: ReturnType<DesktopApi[K]> extends void ? K : never }[Methods];
type Event = Exclude<Methods, Invoke | Send>;

export const INVOKE = {
  initialize: 'app:initialize', refresh: 'app:refresh', updateGeneral: 'settings:general',
  updateNotifications: 'settings:notifications', updateUpdates: 'settings:updates',
  updateStatus: 'updates:status', checkForUpdates: 'updates:check', downloadUpdate: 'updates:download', installUpdate: 'updates:install',
  noticePreview: 'notice:preview',
  browse: 'remote:browse', cancelBrowse: 'remote:browse-cancel', quota: 'remote:quota',
  updateRclone: 'rclone:update',
  updateDaemon: 'settings:daemon', startDaemon: 'daemon:start', stopDaemon: 'daemon:stop', restartDaemon: 'daemon:restart',
  bandwidthLimit: 'daemon:bandwidth', completedTransfers: 'daemon:transferred', resetStats: 'daemon:reset-stats',
  remoteEditor: 'remote:editor', remoteFeatures: 'remote:features', createRemote: 'remote:create', updateRemote: 'remote:update',
  continueRemoteConfig: 'remote:continue-config',
  deleteRemote: 'remote:delete', testRemote: 'remote:test', createCryptRemote: 'remote:crypt', generateSecret: 'remote:generate-secret',
  setConfigPassword: 'config:set-password', hasConfigPassword: 'config:has-password',
  startAuth: 'auth:start', authStatus: 'auth:status', openAuth: 'auth:open', cancelAuth: 'auth:cancel',
  listMountProfiles: 'mount:profiles', saveMountProfile: 'mount:save', deleteMountProfile: 'mount:delete',
  bindProfile: 'profile:bind', mountProfile: 'mount:mount', unmount: 'mount:unmount', unmountAll: 'mount:unmount-all', revealMount: 'mount:reveal',
  mountTypes: 'mount:types', listVfs: 'vfs:list', vfsStats: 'vfs:stats', vfsRefresh: 'vfs:refresh', vfsForget: 'vfs:forget',
  listJobs: 'job:list', saveJob: 'job:save', deleteJob: 'job:delete', runJob: 'job:run', stopJob: 'job:stop',
  mkdir: 'file:mkdir', deleteFile: 'file:delete', purge: 'file:purge',
  moveDirectory: 'file:move-directory', moveFile: 'file:move', pickDirectory: 'native:directory', pickRcloneBinary: 'native:binary',
  unusedDriveLetters: 'native:drive-letters',
  uploadFiles: 'native:upload', downloadFile: 'native:download', openExternal: 'native:external', openPath: 'native:path',
} as const satisfies Record<Invoke, string>;

export const SEND = {
  minimize: 'window:minimize', toggleMaximize: 'window:toggle-maximize', closeWindow: 'window:close',
} as const satisfies Record<Send, string>;

export const EVENTS = {
  onLog: 'daemon:log', onAuth: 'auth:changed', onSnapshot: 'app:snapshot', onSettings: 'settings:changed', onMaximized: 'window:maximized',
  onUpdateStatus: 'updates:status', onOpenSettings: 'ui:open-settings',
} as const satisfies Record<Event, string>;
