import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { readFile, readlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_SYMLINK_HOPS = 40;
const LEASE_ATTEMPTS = 3;
const LOCK_MODE = 0o600;
const IDENTITY_HEX_LENGTH = 16;
const IDENTITY_PROBE_TIMEOUT_MS = 2_000;
const IDENTITY_PROBE_ATTEMPTS = 3;
const IDENTITY_RETRY_DELAY_MS = 100;
const WINDOWS_IDENTITY_KEYS = {
  MachineGuid: 'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
  BootId: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters',
};

export type Identity = { machine: string | null; boot: string | null; pidNamespace: string | null };
type IdentityProbe = [keyof Identity, (signal: AbortSignal) => Promise<string | undefined>];

function hashIdentity(raw: string | undefined): string | null {
  const value = raw?.trim();
  return value ? createHash('sha256').update(value).digest('hex').slice(0, IDENTITY_HEX_LENGTH) : null;
}

const identityCommand = (file: string, args: string[], signal?: AbortSignal) => new Promise<string>((resolve, reject) => {
  execFile(file, args, { encoding: 'utf8', windowsHide: true, signal }, (error, stdout) => error ? reject(error) : resolve(stdout));
});

async function waitForSignal<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, pending]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function createIdentityReader({
  platform = process.platform,
  queryWindowsRegistry = (value, signal) => identityCommand('reg.exe', ['query', WINDOWS_IDENTITY_KEYS[value], '/v', value], signal),
  delay = (ms, signal) => sleep(ms, undefined, { signal }),
}: {
  platform?: NodeJS.Platform;
  queryWindowsRegistry?: (value: 'MachineGuid' | 'BootId', signal?: AbortSignal) => Promise<string | undefined>;
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
} = {}): (signal?: AbortSignal) => Promise<Identity> {
  const cached: Identity = { machine: null, boot: null, pidNamespace: null };
  const probes: IdentityProbe[] = [];
  if (platform === 'linux') {
    probes.push(
      ['machine', async (signal) => {
        const options = { encoding: 'utf8', signal } as const;
        const machine = await readFile('/etc/machine-id', options).catch(() => undefined);
        return machine?.trim() || readFile('/var/lib/dbus/machine-id', options);
      }],
      ['boot', (signal) => readFile('/proc/sys/kernel/random/boot_id', { encoding: 'utf8', signal })],
      ['pidNamespace', () => readlink('/proc/self/ns/pid')],
    );
  } else if (platform === 'darwin') {
    probes.push(
      ['machine', async (signal) => /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(await identityCommand('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], signal))?.[1]],
      ['boot', (signal) => identityCommand('sysctl', ['-n', 'kern.bootsessionuuid'], signal)],
    );
  } else if (platform === 'win32') {
    probes.push(
      ['machine', async (signal) => /MachineGuid[ \t]+REG_SZ[ \t]+(\S+)/.exec(await queryWindowsRegistry('MachineGuid', signal) ?? '')?.[1]],
      ['boot', async (signal) => {
        const value = /BootId[ \t]+REG_DWORD[ \t]+(0x[\da-f]+|\d+)[ \t]*$/im.exec(await queryWindowsRegistry('BootId', signal) ?? '')?.[1];
        return value === undefined ? undefined : String(Number(value));
      }],
    );
  }
  if (platform === 'darwin' || platform === 'win32') cached.pidNamespace = hashIdentity(`${platform}:host`);

  const missing = () => probes.filter(([field]) => cached[field] === null);
  const probe = async (signal: AbortSignal) => {
    let pending = missing();
    for (let attempt = 1; pending.length && attempt <= IDENTITY_PROBE_ATTEMPTS; attempt++) {
      if (attempt > 1) await delay(IDENTITY_RETRY_DELAY_MS, signal);
      const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(IDENTITY_PROBE_TIMEOUT_MS)]);
      await Promise.all(pending.map(async ([field, read]) => {
        const raw = await waitForSignal(read(probeSignal), probeSignal).catch(() => undefined);
        signal.throwIfAborted();
        cached[field] = hashIdentity(raw);
      }));
      pending = missing();
    }
    return { ...cached };
  };
  let active: { controller: AbortController; result: Promise<Identity>; waiters: number } | undefined;
  return async (signal) => {
    signal?.throwIfAborted();
    if (!missing().length) return { ...cached };
    if (!active) {
      const controller = new AbortController();
      const result = probe(controller.signal).finally(() => {
        if (active?.controller === controller) active = undefined;
      });
      result.catch(() => {});
      active = { controller, result, waiters: 0 };
    }
    const batch = active;
    batch.waiters++;
    try {
      return { ...await waitForSignal(batch.result, signal) };
    } finally {
      if (--batch.waiters === 0 && active === batch) {
        active = undefined;
        batch.controller.abort();
      }
    }
  };
}

const localIdentity = createIdentityReader();
const CONFLICT = 'Another LudyRudy process is using this rclone config. Close it or wait and try again.';
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const releasedTokens = new Set<string>();

export interface ConfigLease {
  readonly configPath: string;
  setChildPid(pid: number | null): void;
  release(): void;
}

export interface ConfigLeaseOptions {
  readIdentity?: () => Promise<Identity>;
  signal?: AbortSignal;
}

type Owner = 'daemon' | 'encryption';
type LockRecord = Identity & { token: string; pid: number; childPid: number | null; owner: Owner };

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
    const { token, pid, childPid, machine, boot, pidNamespace } = (JSON.parse(contents) as Partial<LockRecord> | null) ?? {};
    return typeof token === 'string' ? { contents, token, pid, childPid, machine, boot, pidNamespace } : null;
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

function reclaimStaleLock(path: string, token: string, local: Identity): void {
  const stale = readLock(path);
  if (!stale || !local.machine || stale.machine !== local.machine) throw new Error(CONFLICT);
  const { pid, childPid, token: staleToken } = stale;
  const releasedHere = pid === process.pid && releasedTokens.has(staleToken) && (!local.boot || !stale.boot || stale.boot === local.boot) && stale.pidNamespace === local.pidNamespace;
  const priorBoot = Boolean(local.boot && stale.boot && stale.boot !== local.boot);
  if (!releasedHere && !priorBoot && (!local.pidNamespace || stale.pidNamespace !== local.pidNamespace || !isDead(pid) || (childPid != null && !isDead(childPid)))) {
    throw new Error(CONFLICT);
  }
  const directory = `${path}.reclaim`;
  const claim = `${local.machine}-${local.boot ?? 'none'}-${local.pidNamespace ?? 'none'}-${process.pid}-${token}`;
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
      const [machine, boot, pidNamespace, pid] = other.split('-', 4);
      if (machine !== local.machine) throw new Error(CONFLICT);
      const priorBoot = local.boot && boot && boot !== 'none' && boot !== local.boot;
      if (!priorBoot && (!local.pidNamespace || pidNamespace !== local.pidNamespace || !isDead(Number(pid)))) throw new Error(CONFLICT);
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

export async function acquireConfigLease(configPath: string, owner: Owner, { readIdentity, signal }: ConfigLeaseOptions = {}): Promise<ConfigLease> {
  signal?.throwIfAborted();
  const local = readIdentity ? await waitForSignal(readIdentity(), signal) : await localIdentity(signal);
  signal?.throwIfAborted();
  if (!local.machine || !local.boot) throw new Error('Could not verify the local machine and boot identity for the rclone config lock. Try again.');
  configPath = resolveCanonicalConfigPath(configPath);
  const lockPath = `${configPath}.ludyrudy.lock`;
  const record: LockRecord = { token: randomUUID(), pid: process.pid, childPid: null, owner, ...local };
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
        reclaimStaleLock(lockPath, record.token, local);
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
