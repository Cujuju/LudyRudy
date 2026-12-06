import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { ActiveMount, CompletedTransfer, RemoteEntry, RemoteFsFeatures, RemoteQuota, RemoteSummary, TransferStats } from '@shared/types';
import { remotePath } from '@shared/remotePath';
import { daemonPath, isDaemonAbsolute, isWindowsDrivePath } from './daemonPaths';
import { fileSystemDiagnostic, rcFailureDiagnostic, rcJobFailure } from './rcloneErrors';
import { decodeEnvironmentRemotes, decodeJobSubmission, decodeRcResponse, type RcItem, type RcResponse } from './rcloneResponses';
import { NO_CLOBBER, NO_CLOBBER_ACROSS_CONFIGS, type RcFile, type RcRequests } from './rcloneRequests';

export { NO_CLOBBER, NO_CLOBBER_ACROSS_CONFIGS, REPLACE_EXISTING, type RcCopyFile, type RcFile, type RcFs, type RcListRequest, type RcMountOptions } from './rcloneRequests';
export type { RcItem } from './rcloneResponses';
export interface ObservedMount { source: string; view: ActiveMount }
export type BandwidthLimit = Pick<TransferStats, 'bwLimitTx' | 'bwLimitRx'> & { bwLimit: string };
export interface RemoteConfigIdentity { fingerprint: string; appDataRoot: boolean; hasResourceKey: boolean }
interface RequestSignals { deadline?: AbortSignal; cancellation?: AbortSignal }

const REQUEST_TIMEOUT_MS = 5_000;
const REMOTE_OPERATION_TIMEOUT_MS = 30_000;
const REMOTE_OPERATIONS = new Set<keyof RcRequests>([
  'operations/stat', 'operations/list', 'operations/fsinfo', 'operations/about', 'operations/mkdir', 'operations/deletefile', 'vfs/refresh',
]);
const FILE_MUTATIONS = new Set<keyof RcRequests>(['sync/move', 'operations/copyfile', 'operations/movefile', 'operations/purge']);
const FILE_MUTATION_POLL_INTERVAL_MS = 250;
// The grace period covers brief RC outages. The executeId check detects a daemon restart.
const FILE_MUTATION_STATUS_GRACE_MS = 30_000;
const GATEWAY_UNCONFIRMED_STATUSES = new Set([502, 503, 504]);
const MOUNT_TIMEOUT_MS = 60_000;
const SAFE_CONFIG_KEYS = ['type', 'provider', 'region', 'filename_encryption', 'directory_name_encryption'];
const REMOTE_NAME = '[\\p{L}\\p{N}_.+@]+(?:[ -]+[\\p{L}\\p{N}_.+@-]+)*';
const VALID_REMOTE_NAME = new RegExp(`^(?:${REMOTE_NAME})$(?![\\s\\S])`, 'u');
export const validRemoteName = (name: unknown, windows: boolean): name is string => typeof name === 'string' && VALID_REMOTE_NAME.test(name)
  && !(windows && /^[a-z]$/i.test(name));
const PLAIN_TARGET = new RegExp(`^(${REMOTE_NAME}):`, 'u');
const INLINE_TARGET = new RegExp(`^(:?${REMOTE_NAME})[,:]`, 'u');

export function describeFs(fs: string, windows: boolean): { remote: string | null; path: string | null; display: string } {
  if (windows && isWindowsDrivePath(fs)) return { remote: null, path: fs, display: fs };
  const remote = PLAIN_TARGET.exec(fs)?.[1];
  if (remote) return { remote, path: fs.slice(remote.length + 1), display: fs };
  // Inline connection strings can carry passwords and OAuth tokens in their overrides.
  const inline = INLINE_TARGET.exec(fs)?.[1];
  if (inline || fs.startsWith(':')) return { remote: inline ?? null, path: null, display: inline ?? 'Inline backend' };
  return { remote: null, path: fs || null, display: fs };
}
function transferLocation(fs: string | null | undefined, file: string, platform: string | null, mounts: ActiveMount[]) {
  if (!fs) return null;
  const windows = platform === 'win32';
  const { display, remote, path } = describeFs(fs, windows);
  let currentMount: string | null = null;
  let target = null;
  if (remote && path !== null && validRemoteName(remote, windows)) {
    try {
      const root = remotePath(path, true, platform);
      const relative = remotePath(file, true, platform);
      target = { remote, path: [root, relative].filter(Boolean).join('/') };
    } catch {
      // The Browser only accepts paths relative to a configured remote.
    }
  } else if (!remote && path && isDaemonAbsolute(path, platform)) {
    const paths = daemonPath(platform);
    const normalize = (value: string) => windows
      ? paths.normalize(value).replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
      : paths.normalize(value);
    const location = normalize(paths.join(path, file));
    let depth = -1;
    for (const mount of mounts) {
      const point = normalize(windows && /^[A-Z]:$/i.test(mount.mountPoint) ? mount.mountPoint + '/' : mount.mountPoint);
      if (mount.status !== 'mounted' || !isDaemonAbsolute(point, platform)) continue;
      const relative = paths.relative(point, location);
      if (relative === '..' || relative.startsWith('..' + paths.sep) || paths.isAbsolute(relative) || point.length <= depth) continue;
      depth = point.length;
      currentMount = mount.mountPoint;
    }
  }
  return { display, currentMount, target };
}

export const remoteFs = (remote: string, path = '') => `${remote}:${path}`;

function inventoryToken(value: string): string | Record<string, unknown> {
  try {
    const token: unknown = JSON.parse(value);
    if (!token || typeof token !== 'object' || Array.isArray(token)) return value;
    return Object.fromEntries(Object.entries(token).filter(([key]) =>
      key !== 'access_token' && key !== 'expiry' && key !== 'expires_in'));
  } catch {
    return value;
  }
}

function inventorySettings(config: Record<string, string>) {
  const token = config.token === undefined ? undefined : inventoryToken(config.token);
  return Object.keys(config).sort().map((key) => [key, key === 'token' ? token : config[key]]);
}

export class RcloneHttpError extends Error {
  constructor(method: string, readonly status: number, diagnostic?: string, readonly transient = false) {
    super(diagnostic ?? `rclone ${method} returned HTTP ${status}.`);
  }
}

export class RcloneUnavailableError extends Error {}
export class RcloneTimeoutError extends Error {}

function isNoClobber(params: RcRequests[keyof RcRequests] | undefined): boolean {
  return !!params && '_config' in params && (params._config === NO_CLOBBER || params._config === NO_CLOBBER_ACROSS_CONFIGS);
}

const missingPathDiagnostics = ['object not found', 'file does not exist', 'directory not found'].map(fileSystemDiagnostic);

export function emptyIfPathMissing(error: unknown): [] {
  if (error instanceof RcloneHttpError && (error.status === 404 || missingPathDiagnostics.includes(error.message))) return [];
  throw error;
}

export class RcloneClient {
  static readonly #failedRequests = new WeakMap<Error, { client: RcloneClient; method: keyof RcRequests }>();
  readonly endpoint: string;
  private readonly headers: Headers;
  private readonly mountKey = randomBytes(32);
  private environmentRemotes?: Promise<Map<string, string>>;
  #successCount = 0;

  static failedRequest(error: unknown) {
    return error instanceof Error ? RcloneClient.#failedRequests.get(error) : undefined;
  }

  constructor(endpoint: string, auth?: string) {
    const url = URL.parse(endpoint);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('Use an HTTP(S) rclone endpoint without embedded credentials, query, or fragment.');
    }
    if (auth !== undefined) {
      if (auth.indexOf(':') < 1) throw new Error('rclone credentials require a username and password separated by a colon.');
      const host = url.hostname;
      const loopback = host === 'localhost' || host === '[::1]' || (isIP(host) === 4 && host.startsWith('127.'));
      if (url.protocol === 'http:' && !loopback) throw new Error('Use HTTPS for authenticated rclone endpoints outside loopback.');
    }
    url.pathname = url.pathname.replace(/\/*$/, '/');
    this.endpoint = url.href;
    this.headers = new Headers({ 'Content-Type': 'application/json' });
    if (auth) this.headers.set('Authorization', `Basic ${Buffer.from(auth).toString('base64')}`);
  }

  get successCount(): number {
    return this.#successCount;
  }

  async call<K extends keyof RcRequests>(method: K, ...args: {} extends RcRequests[K] ? [RcRequests[K]?] : [RcRequests[K]]): Promise<RcResponse<K>> {
    if (!FILE_MUTATIONS.has(method)) return this.request(method, args[0]);
    try {
      return await this.runFileMutation(method, args[0]);
    } catch (error) {
      if (error instanceof Error) RcloneClient.#failedRequests.set(error, { client: this, method });
      throw error;
    }
  }

  callWithSignal<K extends keyof RcRequests>(
    method: K, signal: AbortSignal, ...args: {} extends RcRequests[K] ? [RcRequests[K]?] : [RcRequests[K]]
  ): Promise<RcResponse<K>> {
    // A managed mount has both a session lifetime and its own request timeout.
    return this.request(method, args[0], method === 'mount/mount' ? { cancellation: signal } : { deadline: signal });
  }

  private async runFileMutation<K extends keyof RcRequests>(method: K, params: RcRequests[K] | undefined): Promise<RcResponse<K>> {
    const unconfirmed = `Could not confirm whether rclone ${method} completed.`;
    const { jobid, executeId } = await this.exchange(method, { ...params, _async: true }, decodeJobSubmission)
      .catch((error: unknown) => {
        if (error instanceof RcloneHttpError && !GATEWAY_UNCONFIRMED_STATUSES.has(error.status)) throw error;
        throw new RcloneUnavailableError(`${unconfirmed} The job submission could not be verified.`);
      });
    let statusFailureStartedAt: number | undefined;
    for (;;) {
      const pollStartedAt = performance.now();
      const status = await this.request('job/status', { jobid }).catch((error: unknown) => {
        if (error instanceof RcloneUnavailableError || error instanceof RcloneTimeoutError
          || (error instanceof RcloneHttpError && GATEWAY_UNCONFIRMED_STATUSES.has(error.status))) {
          statusFailureStartedAt ??= pollStartedAt;
          if (performance.now() - statusFailureStartedAt < FILE_MUTATION_STATUS_GRACE_MS) return;
        }
        throw new RcloneUnavailableError(`${unconfirmed} The job result is unavailable.`);
      });
      if (status) {
        statusFailureStartedAt = undefined;
        if (status.executeId !== executeId) throw new RcloneUnavailableError(`${unconfirmed} The daemon session could not be verified.`);
        if (status.finished) {
          if (status.success) return decodeRcResponse(method, status.output ?? {});
          const failure = rcJobFailure(method, status.error, isNoClobber(params));
          throw new RcloneHttpError(method, failure.status, failure.diagnostic);
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, FILE_MUTATION_POLL_INTERVAL_MS));
    }
  }

  private request<K extends keyof RcRequests>(method: K, params: RcRequests[K] | undefined, signals?: RequestSignals): Promise<RcResponse<K>> {
    return this.exchange(method, params, (value) => decodeRcResponse(method, value), signals);
  }

  private async exchange<Result>(
    method: keyof RcRequests, params: RcRequests[keyof RcRequests] | undefined, decode: (value: unknown) => Result,
    { deadline, cancellation }: RequestSignals = {},
  ): Promise<Result> {
    const timeout = method === 'mount/mount' ? MOUNT_TIMEOUT_MS
      : REMOTE_OPERATIONS.has(method) ? REMOTE_OPERATION_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    const deadlineSignal = deadline ?? AbortSignal.timeout(timeout);
    const signal = cancellation ? AbortSignal.any([deadlineSignal, cancellation]) : deadlineSignal;
    const url = new URL(method, this.endpoint);
    const body = JSON.stringify(params ?? {});
    try {
      const response = await fetch(url, {
        method: 'POST', headers: this.headers, signal, redirect: 'error', body,
      }).catch(() => {
        throw new RcloneUnavailableError(`Could not reach rclone for ${method}.`);
      });
      if (!response.ok) {
        const { diagnostic, transient } = await rcFailureDiagnostic(method, response, isNoClobber(params));
        throw new RcloneHttpError(method, response.status, diagnostic, transient);
      }
      const result = decode(await response.json().catch((error: unknown) => {
        if ((method === 'job/status' || method === 'mount/mount') && error instanceof TypeError) {
          throw new RcloneUnavailableError(`Could not read the reply from rclone for ${method}.`);
        }
        return null;
      }));
      this.#successCount += 1;
      return result;
    } catch (error) {
      if (signal.aborted) error = deadline === undefined && signal.reason === deadlineSignal.reason
        ? new RcloneTimeoutError(`rclone ${method} timed out.`) : new Error(`rclone ${method} was cancelled.`);
      if (error instanceof Error) RcloneClient.#failedRequests.set(error, { client: this, method });
      throw error;
    }
  }

  async listRemotes(windows = false): Promise<RemoteSummary[]> {
    return (await this.remoteInventory(windows)).remotes;
  }

  async remoteInventory(windows = false): Promise<{ remotes: RemoteSummary[]; fingerprint: string; configs: Map<string, RemoteConfigIdentity> }> {
    const [{ remotes }, dump, environment] = await Promise.all([
      this.call('config/listremotes'), this.call('config/dump'),
      this.environmentRemotes ??= this.call('core/command', { command: 'listremotes', arg: ['--json', '--config='] })
        .then(decodeEnvironmentRemotes).catch(() => {
          this.environmentRemotes = undefined;
          return new Map<string, string>();
        }),
    ]);
    const configs = new Map<string, RemoteConfigIdentity>();
    const entries = (remotes ?? []).map((name) => {
      // rclone lowercases names in the environment-only listing.
      const envType = environment.get(name.toLowerCase());
      const file = Object.hasOwn(dump, name) ? dump[name] : undefined;
      const source: RemoteSummary['source'] = envType === undefined && file ? 'file' : 'environment';
      const raw: Record<string, string> = (envType === undefined ? file : { type: envType }) ?? {};
      return { name, source, type: raw.type ?? 'unknown', raw, file };
    });
    const inventory = entries.map(({ name, source, type, raw, file }) => {
      const identityConfig = file ?? raw;
      const fileSettings = file && inventorySettings(file);
      const record = JSON.stringify([name, source, type, fileSettings]);
      configs.set(name, {
        fingerprint: createHash('sha256').update(record).digest('hex'),
        appDataRoot: identityConfig.root_folder_id === 'appDataFolder', hasResourceKey: !!identityConfig.resource_key,
      });
      return record;
    }).sort();
    // Keep the config fingerprint in main; the renderer receives only a revision counter.
    const fingerprint = createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
    const summaries = entries.map(({ name, source, type, raw }) => {
      const config = Object.fromEntries(SAFE_CONFIG_KEYS.flatMap((key) => typeof raw[key] === 'string' ? [[key, raw[key]]] : []));
      const isCrypt = type === 'crypt';
      const hasCryptSettings = isCrypt && source === 'file';
      const target = describeFs(isCrypt && typeof raw.remote === 'string' ? raw.remote : '', windows);
      if (target.display) config.remote = target.display;
      return {
        name, source, type, isCrypt,
        // rclone's drive backend falls back to its shared OAuth client only without a client ID, service account, or env_auth.
        usesSharedClient: source === 'file' && type === 'drive' && !raw.client_id && !raw.service_account_file && !raw.service_account_credentials
          && !/^(?:1|t|true)$/i.test(raw.env_auth ?? ''),
        targetRemote: target.remote, targetPath: target.path,
        filenameEncryption: hasCryptSettings ? config.filename_encryption ?? 'standard' : null,
        directoryNameEncryption: hasCryptSettings ? !/^(?:false|f|0)$/i.test(config.directory_name_encryption ?? '') : null,
        config,
      };
    });
    return { remotes: summaries, fingerprint, configs };
  }

  async bandwidthLimit(rate?: string): Promise<BandwidthLimit> {
    const limit = await this.call('core/bwlimit', rate === undefined ? {} : { rate });
    return { bwLimit: limit.rate, bwLimitTx: limit.bytesPerSecondTx, bwLimitRx: limit.bytesPerSecondRx };
  }

  async stats(windows = false): Promise<Omit<TransferStats, keyof BandwidthLimit>> {
    const stats = await this.call('core/stats');
    const { bytes, totalBytes, speed, eta, transfers, totalTransfers, checks, errors } = stats;
    const fsDisplay = (value: string | null | undefined) => value ? describeFs(value, windows).display : null;
    return { bytes, totalBytes, speed, eta, transfers, totalTransfers, checks, errors,
      transferring: (stats.transferring ?? []).map(({ name, bytes, size, speed, eta, srcFs, dstFs }) => ({
        name, size, bytes: bytes ?? 0, speed: speed ?? 0, eta: eta ?? null, srcFs: fsDisplay(srcFs), dstFs: fsDisplay(dstFs),
      })) };
  }

  async observeMounts(windows: boolean): Promise<ObservedMount[]> {
    const { mountPoints } = await this.call('mount/listmounts');
    return (mountPoints ?? []).map(({ Fs, MountPoint, MountedOn }) => ({
      source: Fs,
      view: {
        id: createHmac('sha256', this.mountKey).update(JSON.stringify([Fs, MountPoint, MountedOn])).digest('hex'),
        profileId: null, fs: describeFs(Fs, windows).display, mountPoint: MountPoint, mountedOn: MountedOn ?? null, status: 'mounted',
      },
    }));
  }

  async mounts(windows = false): Promise<ActiveMount[]> {
    return (await this.observeMounts(windows)).map(({ view }) => view);
  }

  async mountTypes(): Promise<string[]> {
    const { mountTypes } = await this.call('mount/types');
    return mountTypes ?? [];
  }

  async refreshVfs(fs: string, directory: string, recursive: boolean): Promise<void> {
    const { result } = await this.call('vfs/refresh', { fs, ...(directory ? { dir: directory } : {}), recursive: String(recursive) });
    const outcome = Object.hasOwn(result, directory) ? result[directory] : undefined;
    if (outcome !== 'OK') {
      throw new Error(fileSystemDiagnostic(outcome) ?? 'rclone could not refresh the mount cache.');
    }
  }

  async list(remote: string, path: string, showEncrypted = false, signal?: AbortSignal): Promise<RemoteEntry[]> {
    return this.listAt({ fs: remoteFs(remote), remote: path }, showEncrypted, signal);
  }

  async listAt(target: RcFile, showEncrypted = false, signal?: AbortSignal): Promise<RemoteEntry[]> {
    const { list } = await this.request('operations/list', {
      ...target, _config: { UseServerModTime: true },
      ...(showEncrypted ? { opt: { showEncrypted } } : {}),
    }, { cancellation: signal });
    return (list ?? []).map(toRemoteEntry);
  }

  async listRecursive(remote: string, path: string): Promise<RemoteEntry[]> {
    const { list } = await this.call('operations/list', { fs: remoteFs(remote), remote: path, opt: { recurse: true } });
    return (list ?? []).map(toRemoteEntry);
  }

  fsFeatures(remote: string) {
    return this.fsFeaturesAt(remoteFs(remote));
  }

  async fsFeaturesAt(fs: string): Promise<RemoteFsFeatures & { root: string }> {
    const { Features, Root } = await this.call('operations/fsinfo', { fs });
    return {
      caseInsensitive: Features?.CaseInsensitive ?? false,
      bucketBased: Features?.BucketBased ?? false,
      bucketBasedRootOk: Features?.BucketBasedRootOK ?? false,
      root: Root ?? '',
    };
  }

  async stat(remote: string, path: string): Promise<RemoteEntry | null> {
    const { item } = await this.call('operations/stat', { fs: remoteFs(remote), remote: path });
    return item ? toRemoteEntry(item) : null;
  }

  async requireMissingDestination(target: RcFile, listing: 'skip' | 'nonempty' | 'any' = 'nonempty'): Promise<void> {
    const { item } = await this.call('operations/stat', target);
    const entries = item || listing === 'skip' ? undefined : await this.listAt(target).catch((error: unknown) => {
      emptyIfPathMissing(error);
      return undefined;
    });
    if (item || (entries && (listing === 'any' || entries.length))) {
      throw new Error('The destination already exists.');
    }
  }

  async transferred(platform: string | null = null, mounts: ActiveMount[] = []): Promise<CompletedTransfer[]> {
    const { transferred } = await this.call('core/transferred');
    return (transferred ?? []).map(({ name, size, bytes, checked, started_at, completed_at, error, srcFs, dstFs }) => ({
      source: transferLocation(srcFs, name, platform, mounts), destination: transferLocation(dstFs, '', platform, mounts),
      name, size, bytes, checked, startedAt: started_at, completedAt: completed_at, failed: !!error,
    }));
  }

  async quota(remote: string): Promise<RemoteQuota> {
    const { total, used, free, trashed, other } = await this.call('operations/about', { fs: remoteFs(remote) });
    return { total: total ?? null, used: used ?? null, free: free ?? null, trashed: trashed ?? null, other: other ?? null };
  }
}

function toRemoteEntry(item: RcItem): RemoteEntry {
  return {
    path: item.Path, name: item.Name, size: item.Size, mimeType: item.MimeType ?? '',
    modTime: item.ModTime ?? '', isDir: item.IsDir,
    ...(item.ID ? { id: item.ID } : {}),
    ...(item.Tier ? { tier: item.Tier } : {}),
    ...(item.Encrypted ? { encrypted: item.Encrypted } : {}),
  };
}
