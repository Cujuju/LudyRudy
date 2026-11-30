import { hash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { posix } from 'node:path';
import { VAULT_MOUNT } from './fixtures.mts';
import type { RcItem, RcResponse } from '../../src/main/rcloneResponses.ts';

const KIB = 1024;
const MIB = KIB ** 2;
const GIB = KIB ** 3;
const BANDWIDTH_UNITS = ['B', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei'];
const MAX_BANDWIDTH_EXCLUSIVE = 2 ** 63;
const DECIMAL_DIGITS = String.raw`\d(?:_?\d)*`;
const HEX_DIGITS = String.raw`[0-9a-f](?:_?[0-9a-f])*`;
const BANDWIDTH_DECIMAL = new RegExp(`^[+-]?(?:${DECIMAL_DIGITS}(?:\\.(?:${DECIMAL_DIGITS})?)?|\\.${DECIMAL_DIGITS})(?:e[+-]?${DECIMAL_DIGITS})?$`, 'i');
const BANDWIDTH_HEX = new RegExp(`^([+-]?)0x(?:_?(${HEX_DIGITS})(?:\\.(${HEX_DIGITS})?)?|\\.(${HEX_DIGITS}))p([+-]?${DECIMAL_DIGITS})$`, 'i');
const UNLIMITED_BANDWIDTH = { rate: 'off', bytes: -1 };
const DEMO_TIMESTAMP = '2026-11-20T18:45:00Z';
const JOURNAL = { name: 'journal.txt', encrypted: 'encrypted-journal' };
const RELEASE_MOUNTS: Partial<Record<string, string[]>> = {
  'win32-x64': ['cmount'],
  'linux-x64': ['mount', 'mount2', 'nfsmount'],
  'darwin-x64': ['cmount', 'mount2', 'nfsmount'],
  'darwin-arm64': ['cmount', 'nfsmount'],
};
const REMOTES = {
  gdrive: { type: 'drive', token: JSON.stringify({ access_token: randomUUID() }) },
  'gdrive-vault': { type: 'crypt', remote: 'gdrive:vault', filename_encryption: 'standard', directory_name_encryption: 'true' },
  'b2-backups': { type: 'b2' },
  's3-media': { type: 's3', provider: 'AWS', region: 'us-west-2' },
  'nas-sftp': { type: 'sftp', host: 'nas.example.test', port: '2222', key_use_agent: 'true' },
};

function item(path: string, type?: string, size = 0): RcItem {
  return { Path: path, Name: path.split('/').at(-1)!, Size: type ? size : -1, MimeType: type ?? 'inode/directory', ModTime: DEMO_TIMESTAMP, IsDir: !type };
}

const LISTINGS: Record<string, Record<string, RcItem[]>> = {
  gdrive: {
    '': [item('Documents'), item('Photos'), item('schedule.pdf', 'application/pdf', 850_000)],
    Documents: [item('Documents/field-notes.txt', 'text/plain', 12_000)],
  },
  'gdrive-vault': { '': [item('Archive'), item('Private'), item(JOURNAL.name, 'text/plain', 14_100)] },
  'b2-backups': { '': [item('laptop-backups'), item('photo-backups')] },
  's3-media': { '': [item('media-library'), item('raw-uploads')] },
  'nas-sftp': { '': [item('home'), item('shared')] },
};
const PROVIDERS = [
  ['drive', 'Google Drive'], ['crypt', 'Encrypt and decrypt a remote'], ['b2', 'Backblaze B2'], ['s3', 'Amazon S3'],
  ['sftp', 'SSH File Transfer Protocol'], ['onedrive', 'Microsoft OneDrive'], ['dropbox', 'Dropbox'], ['webdav', 'WebDAV'],
  ['box', 'Box'], ['pcloud', 'pCloud'], ['mega', 'MEGA'], ['local', 'Local filesystem'], ['memory', 'In-memory storage'],
].map(([Name, Description]) => ({
  Name, Prefix: Name, Description, Options: Name === 'crypt' ? [
    { Name: 'remote', Required: true }, { Name: 'password', IsPassword: true, Required: true },
    { Name: 'filename_encryption', Default: 'standard', Exclusive: true, Examples: [
      { Value: 'standard', Help: 'Encrypt filenames' }, { Value: 'obfuscate', Help: 'Obfuscate filenames' },
      { Value: 'off', Help: 'Keep filenames visible' },
    ] }, { Name: 'directory_name_encryption', Default: true, Type: 'bool' },
  ] : Name === 'sftp' ? [
    { Name: 'host', Required: true, Sensitive: true }, { Name: 'user', Sensitive: true }, { Name: 'pass', IsPassword: true },
    { Name: 'key_use_agent', Default: false, Type: 'bool' },
    { Name: 'port', Default: 22, Advanced: true }, { Name: 'key_file', Advanced: true },
  ] : ['drive', 'onedrive', 'dropbox', 'box', 'pcloud'].includes(Name ?? '') ? [{ Name: 'token' }] : [],
}));
const TRANSFER = {
  name: 'Photos/field-trip.zip', size: 512 * MIB, bytes: 256 * MIB, speed: 8 * MIB, eta: 32,
  srcFs: 'gdrive:Photos', dstFs: 'gdrive-vault:Archive',
};
const EMPTY_STATS: RcResponse<'core/stats'> = {
  bytes: 0, totalBytes: 0, speed: 0, eta: null, transfers: 0, totalTransfers: 0, checks: 0, errors: 0,
};

interface DemoPath {
  name: string;
  entries: Map<string, RcItem>;
  key: string;
}

class DemoOperationError extends Error {}

function parseBandwidthAmount(input: string): number {
  if (BANDWIDTH_DECIMAL.test(input)) return Number(input.replaceAll('_', ''));
  const hex = BANDWIDTH_HEX.exec(input);
  if (!hex) return NaN;
  const [, sign, integer = '', fractional, leadingFractional, exponent] = hex;
  const fraction = (fractional ?? leadingFractional ?? '').replaceAll('_', '');
  const digits = (integer.replaceAll('_', '') + fraction).replace(/^0+/, '');
  if (!digits) return 0;

  // Keep enough mantissa bits for float64 rounding without overflowing before scaling.
  const hexDigitsForFloat64 = 16;
  const bitsPerHexDigit = 4;
  const significant = digits.slice(0, hexDigitsForFloat64);
  const sticky = /[1-9a-f]/i.test(digits.slice(hexDigitsForFloat64)) ? '1' : '0';
  const power = Number(exponent?.replaceAll('_', '')) + bitsPerHexDigit * (digits.length - significant.length - fraction.length - 1);
  const minimumNormalExponent = -1022;
  const scale = Math.max(power, minimumNormalExponent);
  const value = Number('0x' + significant + sticky) * 2 ** (power - scale) * 2 ** scale;
  return sign === '-' ? -value : value;
}

function parseBandwidthRate(input: string) {
  if (input.toLowerCase() === 'off') return UNLIMITED_BANDWIDTH;
  const suffix = /(?:[kKmMgGtTpPeE](?:i[bB]|[iI])?|[bB])$/.exec(input)?.[0] ?? '';
  const amount = parseBandwidthAmount(input.slice(0, input.length - suffix.length));
  const unit = suffix[0]?.toLowerCase() ?? 'k';
  const power = BANDWIDTH_UNITS.findIndex((suffix) => suffix[0]?.toLowerCase() === unit);
  const scaled = amount * KIB ** power;
  if (!Number.isFinite(scaled) || scaled < 0 || scaled >= MAX_BANDWIDTH_EXCLUSIVE) throw new DemoOperationError('Invalid bandwidth rate.');
  const bytes = Math.trunc(scaled);
  if (bytes === 0) return UNLIMITED_BANDWIDTH;
  const displayPower = BANDWIDTH_UNITS.findLastIndex((_, index) => bytes >= KIB ** index);
  const value = bytes / KIB ** displayPower;
  const normalized = (Number.isInteger(value) ? String(value) : value.toFixed(3)) + BANDWIDTH_UNITS[displayPower];
  return { rate: normalized, bytes };
}

function parseBandwidth(rate: unknown): RcResponse<'core/bwlimit'> {
  if (typeof rate !== 'string') throw new Error('Expected a bandwidth rate string.');
  const [txRate = '', rxRate = txRate, extra] = rate.split(':');
  if (extra !== undefined) throw new DemoOperationError('Invalid bandwidth rate.');
  const tx = parseBandwidthRate(txRate);
  const rx = rxRate === txRate ? tx : parseBandwidthRate(rxRate);
  return {
    rate: tx.bytes === rx.bytes ? tx.rate : tx.rate + ':' + rx.rate,
    bytesPerSecondTx: tx.bytes,
    bytesPerSecondRx: rx.bytes,
  };
}

function configPrompt(config: Record<string, unknown>, opt: unknown) {
  if (config.type !== 'drive') return {};
  const continuing = opt !== null && typeof opt === 'object' && 'continue' in opt && opt.continue === true;
  if (!continuing && !config.client_id) {
    return { State: 'client_id_warning', Option: { Name: 'config_shared_client_id', Type: 'bool' } };
  }
  if (!continuing || ('state' in opt && opt.state === 'client_id_warning' && 'result' in opt && opt.result === 'true')) {
    return config.token
      ? { State: '*oauth-confirm,teamdrive,oauth,', Option: { Name: 'config_refresh_token', Type: 'bool' } }
      : { State: '*oauth-islocal,teamdrive,oauth,', Option: { Name: 'config_is_local', Type: 'bool' } };
  }
  if ('state' in opt && opt.state === '*oauth-confirm,teamdrive,oauth,' && 'result' in opt && opt.result === 'false') {
    return { State: 'teamdrive_ok', Option: { Name: 'config_change_team_drive', Type: 'bool' } };
  }
  if (!('state' in opt) || opt.state !== 'teamdrive_ok' || !('result' in opt) || opt.result !== 'false') {
    return { Error: 'Unexpected demo continuation.' };
  }
  return {};
}

export async function startDemoRclone() {
  const auth = `demo:${randomUUID()}`;
  const authorization = `Basic ${Buffer.from(auth).toString('base64')}`;
  const mountPoints = new Map([[VAULT_MOUNT, { Fs: 'gdrive-vault:', MountPoint: VAULT_MOUNT, MountedOn: DEMO_TIMESTAMP }]]);
  const remotes: Record<string, Record<string, unknown>> = Object.assign(Object.create(null), structuredClone(REMOTES));
  const listings = new Map(Object.entries(structuredClone(LISTINGS)).map(([name, dirs]) => [
    name, new Map(Object.values(dirs).flatMap((entries) => entries.map((entry) => [entry.Path, entry] as const))),
  ]));
  const jobs = new Map<number, { stopped: boolean; started: number; work: () => void; success?: boolean }>();
  const JOB_DURATION_MS = 500;
  let nextJob = 0;
  let bandwidth = parseBandwidth(UNLIMITED_BANDWIDTH.rate);
  let stats = {
    ...EMPTY_STATS, bytes: 768 * MIB, totalBytes: GIB, speed: TRANSFER.speed, eta: TRANSFER.eta,
    transfers: 2, totalTransfers: 3, checks: 12, transferring: [TRANSFER],
  } as RcResponse<'core/stats'>;
  const demoCompleted = {
    name: 'Documents/reports.zip', size: 512 * MIB, bytes: 512 * MIB, checked: false,
    started_at: DEMO_TIMESTAMP, completed_at: DEMO_TIMESTAMP,
  };
  const history = [demoCompleted];
  let malformedHistory = false;
  let failedListingPath: string | undefined;
  let largeListing: { path: string; count: number } | undefined;
  let closing: Promise<void> | undefined;

  function asString(value: unknown): string {
    if (typeof value !== 'string') throw new Error('Expected a string.');
    return value;
  }

  function configValues(parameters: unknown): Record<string, string> {
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error('Expected config parameters.');
    return Object.fromEntries(Object.entries(parameters).map(([key, value]) => [
      key, /^(password2?|pass)$/.test(key) ? hash('sha256', String(value)) : String(value),
    ]));
  }

  function fsPath(fs: unknown, path: unknown = ''): DemoPath {
    const filesystem = asString(fs);
    const name = filesystem.split(':')[0] ?? '';
    const entries = listings.get(name);
    if (!entries) throw new Error('Unknown remote.');
    const root = filesystem.slice(name.length + 1);
    const base = remotes[name]?.type === 'local' && root === '/' ? root : root.replace(/\/$/, '');
    const key = posix.join(base, asString(path)).replace(/^\.\/?$/, '');
    return { name, entries, key };
  }

  function vfsSource(fs: unknown): string {
    const mounts = [...mountPoints.values()];
    if (fs === undefined) {
      if (mounts.length === 1) return mounts[0]!.Fs;
      throw new DemoOperationError(mounts.length ? 'more than one VFS active - need "fs" parameter' : 'no VFS active and "fs" parameter not supplied');
    }
    const name = asString(fs);
    const matches = mounts.filter(({ Fs }) => Fs === name);
    if (!matches.length) throw new DemoOperationError(`no VFS found with name ${JSON.stringify(name)}`);
    if (matches.length > 1) throw new DemoOperationError(`more than one VFS active with name ${JSON.stringify(name)}`);
    return name;
  }

  function children(entries: Map<string, RcItem>, path: string): RcItem[] {
    const prefix = path.endsWith('/') ? path : `${path}/`;
    return [...entries.values()].filter(({ Path }) => Path === path || !path || Path.startsWith(prefix));
  }

  function isRoot(key: string): boolean {
    return key === '' || key === '/';
  }

  function makeDir(entries: Map<string, RcItem>, path: string): void {
    for (let dir = path; dir && dir !== '.' && dir !== '/'; ) {
      if (!entries.has(dir)) entries.set(dir, item(dir));
      const parent = posix.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  function encryptedPath(name: string, key: string, isDir: boolean, config: Record<string, unknown>): string {
    if (name === 'gdrive-vault' && key === JOURNAL.name && !isDir) return JOURNAL.encrypted;
    return key.split('/').map((part, index, parts) => {
      const directory = isDir || index < parts.length - 1;
      if (config.filename_encryption === 'off') return directory ? part : `${part}.bin`;
      if (directory && config.directory_name_encryption === 'false') return part;
      return `encrypted-${hash('sha256', part)}`;
    }).join('/');
  }

  function entryPaths(path: DemoPath, isDir: boolean): DemoPath[] {
    const paths = [path];
    const visited = new Set([path.name]);
    let config = remotes[path.name];
    while (config?.type === 'crypt') {
      path = fsPath(config.remote, encryptedPath(path.name, path.key, isDir, config));
      if (visited.has(path.name)) throw new Error('Circular crypt remote chain.');
      visited.add(path.name);
      paths.push(path);
      config = remotes[path.name];
    }
    return paths;
  }

  function writeEntry(path: DemoPath, entry: RcItem): void {
    if (isRoot(path.key)) return;
    for (const { entries, key } of entryPaths(path, entry.IsDir)) {
      makeDir(entries, posix.dirname(key));
      entries.set(key, { ...entry, Path: key, Name: posix.basename(key) });
    }
  }

  function deleteCryptAliases({ name, key }: DemoPath): void {
    for (const [alias, entries] of listings) {
      const config = remotes[alias];
      if (config?.type !== 'crypt' || typeof config.remote !== 'string' || !config.remote.startsWith(`${name}:`)) continue;
      for (const entry of entries.values()) {
        if (entry.IsDir || fsPath(config.remote, encryptedPath(alias, entry.Path, false, config)).key !== key) continue;
        entries.delete(entry.Path);
        deleteCryptAliases({ name: alias, entries, key: entry.Path });
      }
    }
  }

  function deleteEntry(path: DemoPath, isDir: boolean): void {
    for (const target of entryPaths(path, isDir)) {
      target.entries.delete(target.key);
      if (!isDir) deleteCryptAliases(target);
    }
  }

  const vault = fsPath('gdrive-vault:');
  for (const entry of vault.entries.values()) writeEntry({ ...vault, key: entry.Path }, entry);

  function recordCopy(name: string, bytes: number): void {
    const timestamp = new Date().toISOString();
    stats.bytes += bytes;
    stats.totalBytes += bytes;
    stats.transfers++;
    stats.totalTransfers++;
    history.push({ name, size: bytes, bytes, checked: false, started_at: timestamp, completed_at: timestamp });
  }

  function noClobber(input: Record<string, unknown>): boolean {
    const config = input._config as { NoClobber?: boolean; Immutable?: boolean; IgnoreTimes?: boolean } | undefined;
    return config?.NoClobber === true || (config?.Immutable === true && config.IgnoreTimes === true);
  }

  function transfer(input: Record<string, unknown>, move = false) {
    const source = fsPath(input.srcFs, input.srcRemote);
    const target = fsPath(input.dstFs, input.dstRemote);
    const entry = source.entries.get(source.key);
    if (!entry || entry.IsDir) throw new Error('Source file does not exist.');
    if (move && noClobber(input) && target.entries.has(target.key)) {
      throw new DemoOperationError(target.entries.get(target.key)?.IsDir ? 'is a directory not a file' : 'immutable file modified');
    }
    if (source.entries === target.entries && source.key === target.key) return {};
    writeEntry(target, entry);
    if (move) deleteEntry(source, false);
    else recordCopy(asString(input.srcRemote), entry.Size);
    return {};
  }

  function sync(input: Record<string, unknown>, mode: 'copy' | 'sync' | 'move') {
    const source = fsPath(input.srcFs);
    const target = fsPath(input.dstFs);
    const dryRun = (input._config as { DryRun?: boolean } | undefined)?.DryRun;
    const immutableMove = mode === 'move' && noClobber(input);
    const rules = (input._filter as { ExcludeRule?: string[] } | undefined)?.ExcludeRule ?? [];
    const excluded = (name: string) => rules.some((rule) => posix.matchesGlob(name, rule) || posix.matchesGlob(posix.basename(name), rule));
    const relative = (root: string, path: string) => (!root ? path : root.endsWith('/') ? path.slice(root.length) : path.slice(root.length + 1));
    const work = () => {
      if (dryRun || (source.entries === target.entries && source.key === target.key)) return;
      const registry = new Set<string>();
      const sourceEntries = children(source.entries, source.key);
      if (immutableMove && target.entries.get(target.key)?.IsDir === false) throw new DemoOperationError('is a file not a directory');
      if (mode === 'move') writeEntry(target, item(target.key));
      for (const entry of sourceEntries) {
        const name = relative(source.key, entry.Path);
        if (!name || excluded(name)) continue;
        const key = posix.join(target.key, name);
        registry.add(key);
        const existing = target.entries.get(key);
        if (immutableMove && existing && (!entry.IsDir || !existing.IsDir)) {
          throw new DemoOperationError(entry.IsDir ? 'is a file not a directory'
            : existing.IsDir ? 'is a directory not a file' : 'immutable file modified');
        }
        writeEntry({ ...target, key }, entry);
        if (mode === 'move' && !entry.IsDir) deleteEntry({ ...source, key: entry.Path }, false);
      }
      if (mode === 'move' && input.deleteEmptySrcDirs === true) {
        for (const { Path, IsDir } of sourceEntries.toReversed()) {
          if (!IsDir || excluded(relative(source.key, Path))) continue;
          if (children(source.entries, Path).length === 1) deleteEntry({ ...source, key: Path }, true);
        }
      }
      if (mode === 'sync') {
        for (const entry of children(target.entries, target.key)) {
          const name = relative(target.key, entry.Path);
          if (name && !excluded(name) && !registry.has(entry.Path)) deleteEntry({ ...target, key: entry.Path }, entry.IsDir);
        }
      }
    };
    if (input._async !== true) { work(); return {}; }
    const jobid = ++nextJob;
    jobs.set(jobid, { started: Date.now(), stopped: false, work });
    return { jobid, executeId: 'demo' };
  }

  function jobStatus(id: unknown) {
    if (typeof id !== 'number') throw new Error('Expected a job ID.');
    const job = jobs.get(id);
    if (!job) throw new Error('Unknown job.');
    if (job.success === undefined && (job.stopped || Date.now() - job.started >= JOB_DURATION_MS)) {
      try {
        if (!job.stopped) job.work();
        job.success = !job.stopped;
      } catch {
        job.success = false;
      }
    }
    const error = job.stopped ? 'job stopped' : job.success === false ? 'Demo job failed.' : '';
    return { id, executeId: 'demo', finished: job.success !== undefined, success: job.success ?? false, error };
  }
  const methods: Record<string, (input: Record<string, unknown>) => object> = {
    '/rc/noop': (input) => input,
    '/core/version': () => ({ version: 'v1.76.0', os: process.platform === 'win32' ? 'windows' : process.platform }),
    '/core/pid': () => ({ pid: process.pid }),
    '/core/quit': () => { setImmediate(() => { void close().catch((error) => console.error('[demo]', error)); }); return {}; },
    '/core/stats-reset': () => { stats = { ...EMPTY_STATS }; history.length = 0; return {}; },
    '/core/stats': () => stats,
    '/core/transferred': () => {
      if (malformedHistory) {
        malformedHistory = false;
        return { transferred: {} };
      }
      return { transferred: history };
    },
    '/core/bwlimit': ({ rate }) => {
      if (rate !== undefined) bandwidth = parseBandwidth(rate);
      return bandwidth;
    },
    '/config/listremotes': () => ({ remotes: Object.keys(remotes) }),
    '/config/dump': () => remotes,
    '/config/get': ({ name }) => remotes[asString(name)] ?? {},
    '/config/paths': () => ({ config: '/demo/rclone.conf', cache: '/demo/cache', temp: '/demo/tmp' }),
    '/config/providers': () => ({ providers: PROVIDERS }),
    '/config/create': ({ name: value, type, parameters, opt }) => {
      const name = asString(value);
      if (listings.has(name) || !PROVIDERS.some(({ Name }) => Name === type)) throw new Error('Invalid remote configuration.');
      remotes[name] = { ...configValues(parameters), type };
      listings.set(name, new Map());
      return configPrompt(remotes[name], opt);
    },
    '/config/update': ({ name: value, parameters, opt }) => {
      const name = asString(value);
      if (!listings.has(name)) throw new Error('Unknown remote.');
      remotes[name] = { ...remotes[name], ...configValues(parameters) };
      return configPrompt(remotes[name], opt);
    },
    '/config/delete': ({ name }) => {
      delete remotes[asString(name)];
      listings.delete(asString(name));
      return {};
    },
    '/mount/types': () => ({ mountTypes: RELEASE_MOUNTS[`${process.platform}-${process.arch}`] ?? ['mount'] }),
    '/mount/unmountall': () => { mountPoints.clear(); return {}; },
    '/mount/listmounts': () => ({ mountPoints: [...mountPoints.values()] }),
    '/mount/mount': ({ fs, mountPoint }) => {
      if (typeof fs !== 'string' || typeof mountPoint !== 'string') throw new Error('fs and mountPoint are required.');
      fsPath(fs);
      if (mountPoints.has(mountPoint)) throw new Error('Mount point is already in use.');
      mountPoints.set(mountPoint, { Fs: fs, MountPoint: mountPoint, MountedOn: new Date().toISOString() });
      return { mountPoint };
    },
    '/mount/unmount': ({ mountPoint }) => {
      if (typeof mountPoint !== 'string' || !mountPoints.delete(mountPoint)) throw new Error('Unknown mount point.');
      return {};
    },
    '/vfs/list': () => ({ vfses: [...new Set([...mountPoints.values()].map(({ Fs }) => Fs))] }),
    '/vfs/stats': ({ fs }) => {
      const { entries, key } = fsPath(vfsSource(fs));
      const mounted = children(entries, key);
      return { inUse: 0, metadataCache: { files: mounted.filter((entry) => !entry.IsDir).length, dirs: mounted.filter((entry) => entry.IsDir).length } };
    },
    '/vfs/refresh': ({ fs, dir }) => {
      const directory = typeof dir === 'string' ? dir : '';
      const { entries, key } = fsPath(vfsSource(fs), directory);
      return { result: { [directory]: !directory || entries.get(key)?.IsDir ? 'OK' : 'file does not exist' } };
    },
    '/vfs/forget': ({ fs, dir }) => {
      vfsSource(fs);
      return { forgotten: typeof dir === 'string' ? [dir] : [] };
    },
    '/operations/list': ({ fs, remote, opt }) => {
      const { name, entries, key } = fsPath(fs, remote);
      const { recurse, showEncrypted } = (opt ?? {}) as { recurse?: boolean; showEncrypted?: boolean };
      if (name === 'gdrive' && key === failedListingPath) {
        failedListingPath = undefined;
        throw new DemoOperationError('Listing unavailable.');
      }
      if (name === 'gdrive' && largeListing && key === largeListing.path) {
        const { count } = largeListing;
        const digits = String(count).length;
        return { list: Array.from({ length: count }, (_, index) =>
          item(`${key}/file-${String(index + 1).padStart(digits, '0')}.txt`, 'text/plain', 1)) };
      }
      const config = remotes[name];
      const list = children(entries, key).filter(({ Path }) => Path !== key && (recurse || posix.dirname(Path) === (key || '.')));
      if (!showEncrypted || config?.type !== 'crypt') return { list };
      return { list: list.map((entry) => ({ ...entry, Encrypted: posix.basename(encryptedPath(name, entry.Path, entry.IsDir, config)) })) };
    },
    '/operations/fsinfo': ({ fs }) => {
      fsPath(fs);
      return { Features: { CaseInsensitive: false } };
    },
    '/operations/stat': ({ fs, remote }) => {
      const { entries, key } = fsPath(fs, remote);
      return { item: isRoot(key) ? item('') : entries.get(key) ?? null };
    },
    '/operations/mkdir': ({ fs, remote }) => {
      const path = fsPath(fs, remote);
      if (!path.entries.has(path.key)) writeEntry(path, item(path.key));
      return {};
    },
    '/operations/deletefile': ({ fs, remote }) => {
      const path = fsPath(fs, remote);
      if (path.entries.get(path.key)?.IsDir !== false) throw new Error('File does not exist.');
      deleteEntry(path, false);
      return {};
    },
    '/operations/purge': ({ fs, remote }) => {
      const path = fsPath(fs, remote);
      for (const { Path, IsDir } of children(path.entries, path.key)) deleteEntry({ ...path, key: Path }, IsDir);
      return {};
    },
    '/operations/copyfile': (input) => transfer(input),
    '/operations/movefile': (input) => transfer(input, true),
    '/operations/about': ({ fs }) => {
      const filesystem = asString(fs);
      const remote = /^([^:]+):/.exec(filesystem)?.[1];
      if (remote && remotes[remote]?.type === 'memory') {
        throw new DemoOperationError(`Memory root '${filesystem.slice(remote.length + 1)}' doesn't support about`);
      }
      return { total: 100 * GIB, used: 42 * GIB, free: 58 * GIB, trashed: 0, other: 0 };
    },
    '/sync/copy': (input) => sync(input, 'copy'),
    '/sync/sync': (input) => sync(input, 'sync'),
    '/sync/move': (input) => sync(input, 'move'),
    '/job/list': () => ({ executeId: 'demo', jobids: [...jobs.keys()] }),
    '/job/status': ({ jobid }) => jobStatus(jobid),
    '/job/stop': ({ jobid }) => {
      const status = jobStatus(jobid);
      if (!status.finished) jobs.get(status.id)!.stopped = true;
      return {};
    },
  };

  const server = createServer(async (req, res) => {
    function reply(status: number, payload: object): void {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    }
    if (req.headers.authorization !== authorization) { reply(401, { error: 'Authentication required' }); return; }
    if (req.method !== 'POST') { reply(405, { error: 'Expected POST' }); return; }
    const method = methods[req.url ?? ''];
    if (!method) { reply(404, { error: 'Unknown RC method' }); return; }
    try {
      const body: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) body.push(chunk);
      reply(200, method(JSON.parse(Buffer.concat(body).toString('utf8') || '{}')));
    } catch (error) {
      reply(error instanceof DemoOperationError ? 500 : 400, { error: (error as Error).message });
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Demo server did not bind a port.');
  function close(): Promise<void> {
    closing ??= new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
    return closing;
  }
  return {
    endpoint: `http://127.0.0.1:${address.port}`, auth,
    close,
    replaceBrowserListing() {
      remotes.gdrive = { ...remotes.gdrive, root_folder_id: 'new-root' };
      const entry = item('Documents/new-root-file.txt', 'text/plain');
      listings.get('gdrive')?.set(entry.Path, entry);
    },
    failNextBrowserListing(path: string) { failedListingPath = path; },
    setLargeBrowserListing(path: string, count: number) {
      listings.get('gdrive')?.set(path, item(path));
      largeListing = { path, count };
    },
    replaceTransferHistory(name: string) { demoCompleted.name = name; malformedHistory = true; },
  };
}
