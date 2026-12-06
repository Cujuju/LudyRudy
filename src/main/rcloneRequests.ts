import type { MountProfile, RemoteParameters } from '@shared/types';

type NoParams = Record<string, never>;
export type RcFs = string | ({ _name: string } & Record<string, string>);
export interface RcFile { fs: RcFs; remote: string }
export interface RcListRequest extends RcFile { _config?: { UseServerModTime?: boolean }; opt?: { showEncrypted?: boolean; recurse?: boolean } }
// Clear inherited settings to force comparison and preserve destination names.
// rclone checks Immutable before transfer. A destination created during transfer can be replaced without an atomic create-only write.
export const NO_CLOBBER = {
  Immutable: true, IgnoreTimes: true, IgnoreExisting: false, UpdateOlder: false, SizeOnly: false, Checksum: false,
  CompareDest: [], CopyDest: [], NameTransform: [],
} as const;
export const NO_CLOBBER_ACROSS_CONFIGS = { ...NO_CLOBBER, ServerSideAcrossConfigs: true } as const;
// Allow explicit replacement while retaining the settings that force a copy to the requested name.
export const REPLACE_EXISTING = { ...NO_CLOBBER, Immutable: false } as const;
export interface RcCopyFile { srcFs: RcFs; srcRemote: string; dstFs: RcFs; dstRemote: string; _config?: typeof NO_CLOBBER }
export interface RcMountOptions {
  fs: string;
  mountPoint: string;
  mountType?: string;
  mountOpt?: Record<string, string | boolean | number | string[]>;
  vfsOpt?: Record<string, string | boolean | number> & {
    CacheMode: MountProfile['vfsCacheMode']; CacheMaxSize?: string; CacheMaxAge?: string; ReadOnly: boolean;
  };
}
interface RcConfig {
  name: string;
  parameters: RemoteParameters;
  opt: { obscure?: boolean; noObscure?: boolean; nonInteractive?: boolean; continue?: boolean; state?: string; result?: string };
}
interface RcSync { srcFs: string; dstFs: string; _async: true; _config: { DryRun: boolean }; _filter: { ExcludeRule: string[] } }
type VfsTarget = { fs?: string };
type VfsPaths = VfsTarget & Record<string, string | boolean | undefined>;

export interface RcRequests {
  'rc/noop': Record<string, unknown>;
  'core/version': NoParams;
  'core/command': { command: 'listremotes'; arg: ['--json', '--config='] };
  'core/obscure': { clear: string };
  'core/pid': NoParams;
  'core/quit': NoParams;
  'core/stats': NoParams;
  'core/stats-reset': NoParams;
  'core/transferred': NoParams;
  'core/bwlimit': { rate?: string };
  'config/listremotes': NoParams;
  'config/dump': NoParams;
  'config/get': { name: string };
  'config/paths': NoParams;
  'config/providers': NoParams;
  'config/create': RcConfig & { type: string };
  'config/update': RcConfig;
  'config/delete': { name: string };
  'fscache/clear': NoParams;
  'mount/listmounts': NoParams;
  'mount/types': NoParams;
  'mount/mount': RcMountOptions;
  'mount/unmount': { mountPoint: string };
  'mount/unmountall': NoParams;
  'vfs/list': NoParams;
  'vfs/stats': VfsTarget;
  'vfs/refresh': VfsPaths;
  'vfs/forget': VfsPaths;
  'operations/list': RcListRequest;
  'operations/fsinfo': { fs: string };
  'operations/about': { fs: string };
  'operations/stat': RcFile;
  'operations/mkdir': RcFile;
  'operations/deletefile': RcFile;
  'operations/purge': RcFile;
  'operations/copyfile': Omit<RcCopyFile, '_config'> & { _config?: typeof NO_CLOBBER | typeof REPLACE_EXISTING };
  'operations/movefile': Omit<RcCopyFile, '_config'> & { _config?: typeof NO_CLOBBER | typeof NO_CLOBBER_ACROSS_CONFIGS };
  'sync/move': {
    srcFs: string; dstFs: string; createEmptySrcDirs: boolean; deleteEmptySrcDirs: boolean;
    _config?: typeof NO_CLOBBER; _filter?: { ExcludeRule: string[] };
  };
  'sync/copy': RcSync;
  'sync/sync': RcSync;
  'job/list': NoParams;
  'job/status': { jobid: number };
  'job/stop': { jobid: number };
}
