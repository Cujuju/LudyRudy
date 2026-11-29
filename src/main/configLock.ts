import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const MAX_SYMLINK_HOPS = 40;
const LEASE_ATTEMPTS = 3;
const LOCK_MODE = 0o600;
const PID_NAMESPACE_HEX_LENGTH = 16;
function getPidNamespace(): string | null {
  try {
    const host = hostname();
    if (!host) return null;
    const identity = [process.platform, host];
    if (process.platform === 'linux') {
      const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const pidNamespace = readlinkSync('/proc/self/ns/pid');
      if (!bootId || !pidNamespace) return null;
      identity.push(bootId, pidNamespace);
    }
    return createHash('sha256').update(identity.join('\0')).digest('hex').slice(0, PID_NAMESPACE_HEX_LENGTH);
  } catch { return null; }
}
const PID_NAMESPACE = getPidNamespace();
const CONFLICT = 'Another LudyRudy process is using this rclone config. Close it or wait and try again.';
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const releasedTokens = new Set<string>();

export interface ConfigLease {
  readonly configPath: string;
  setChildPid(pid: number | null): void;
  release(): void;
}

type Owner = 'daemon' | 'encryption';
type LockRecord = { token: string; pid: number; childPid: number | null; owner: Owner; namespace: string | null };

export function resolveCanonicalConfigPath(path: string): string {
  let candidate = resolve(path);
  let suffix = '';
  let hops = 0;
  for (;;) {
    try {
      return resolve(realpathSync.native(candidate), suffix);
    } catch (error) {
      if (code(error) !== 'ENOENT' || dirname(candidate) === candidate) throw error;
    }
    const parent = dirname(candidate);
    let link: string | undefined;
    try {
      link = readlinkSync(candidate);
    } catch (error) {
      if (code(error) !== 'ENOENT' && code(error) !== 'EINVAL') throw error;
    }
    if (link !== undefined) {
      if (++hops > MAX_SYMLINK_HOPS) throw new Error('Too many symbolic links in the rclone config path.');
      candidate = resolve(realpathSync.native(parent), link);
    } else {
      suffix = join(basename(candidate), suffix);
      candidate = parent;
    }
  }
}

function readLock(path: string, throwOnReadError = false) {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    if (throwOnReadError && code(error) !== 'ENOENT') throw error;
    return null;
  }
  try {
    const { token, pid, childPid, namespace } = (JSON.parse(contents) as Partial<LockRecord> | null) ?? {};
    return typeof token === 'string' ? { contents, token, pid, childPid, namespace } : null;
  } catch {
    return null;
  }
}

function isDead(pid: number | undefined): boolean {
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return code(error) === 'ESRCH';
  }
}

function reclaimStaleLock(path: string, token: string): void {
  const stale = readLock(path);
  if (!PID_NAMESPACE || stale?.namespace !== PID_NAMESPACE) throw new Error(CONFLICT);
  const { pid, childPid, token: staleToken } = stale;
  const releasedHere = pid === process.pid && releasedTokens.has(staleToken);
  if (!releasedHere && (!isDead(pid) || (childPid != null && !isDead(childPid)))) {
    throw new Error(CONFLICT);
  }
  const directory = `${path}.reclaim`;
  const claim = `${PID_NAMESPACE}-${process.pid}-${token}`;
  const marker = join(directory, claim);
  mkdirSync(directory, { recursive: true });
  try {
    closeSync(openSync(marker, 'wx', LOCK_MODE));
  } catch (error) {
    if (code(error) === 'ENOENT') return; // Another reclaimer removed the empty directory.
    throw error;
  }
  try {
    // Publish an intent before scanning so stale reclaimers cannot delete a replacement lease.
    for (const other of readdirSync(directory)) {
      if (other === claim) continue;
      const [namespace, pid] = other.split('-', 2);
      if (namespace !== PID_NAMESPACE || !isDead(Number(pid))) throw new Error(CONFLICT);
      rmSync(join(directory, other), { force: true });
    }
    if (readLock(path)?.contents === stale.contents) {
      rmSync(path, { force: true });
      releasedTokens.delete(staleToken);
    }
  } finally {
    rmSync(marker, { force: true });
    try {
      rmdirSync(directory);
    } catch (error) {
      if (code(error) !== 'ENOTEMPTY' && code(error) !== 'ENOENT') throw error;
    }
  }
}

export function acquireConfigLease(configPath: string, owner: Owner): ConfigLease {
  configPath = resolveCanonicalConfigPath(configPath);
  const lockPath = `${configPath}.ludyrudy.lock`;
  const record: LockRecord = { token: randomUUID(), pid: process.pid, childPid: null, owner, namespace: PID_NAMESPACE };
  const temp = `${lockPath}.${record.token}.tmp`;
  mkdirSync(dirname(configPath), { recursive: true });
  try {
    writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: LOCK_MODE });
    for (let attempt = 1; ; attempt++) {
      try {
        try {
          linkSync(temp, lockPath);
        } catch (error) {
          const errorCode = code(error) ?? '';
          if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'].includes(errorCode) && !(process.platform === 'win32' && errorCode === 'EINVAL')) throw error;
          copyFileSync(temp, lockPath, constants.COPYFILE_EXCL);
        }
        break;
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
        reclaimStaleLock(lockPath, record.token);
        if (attempt === LEASE_ATTEMPTS) throw new Error(CONFLICT);
      }
    }
  } finally {
    try {
      rmSync(temp, { force: true });
    } catch {
      // An abandoned temp file does not hold the lease.
    }
  }
  const ownsLock = (throwOnReadError = false) => readLock(lockPath, throwOnReadError)?.token === record.token;
  return {
    configPath,
    setChildPid(pid) {
      if (!ownsLock()) throw new Error(CONFLICT);
      const temp = `${lockPath}.${record.token}.update.tmp`;
      try {
        writeFileSync(temp, JSON.stringify({ ...record, childPid: pid }), { flag: 'wx', mode: LOCK_MODE });
        renameSync(temp, lockPath);
      } finally {
        rmSync(temp, { force: true });
      }
    },
    release() {
      try {
        if (!ownsLock(true)) return;
        rmSync(lockPath, { force: true });
        releasedTokens.delete(record.token);
      } catch (error) {
        releasedTokens.add(record.token);
        throw error;
      }
    },
  };
}
