import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { AppSnapshot } from '@shared/ipc';
import { LOG_CAPACITY, type LogLine } from '@shared/types';
import { acquireConfigLease, type ConfigLease } from './configLock';
import { streamDaemonLogs } from './daemonLog';
import { argument, profileFile, resolveRclone } from './paths';
import { localVersion, mountBackend } from './prereqs';
import { RcloneClient, RcloneUnavailableError, validRemoteName, type BandwidthLimit } from './rcloneClient';
import { associateMounts } from './mountIdentity';
import { getSettings, readConfigPassword } from './settingsStore';
import { createSerialQueue } from './serialQueue';

const ATTACHED_AUTH_ENV = 'LUDYRUDY_RCLONE_AUTH';
const attachedAuthFromEnvironment = process.env[ATTACHED_AUTH_ENV];
delete process.env[ATTACHED_AUTH_ENV];

const LOOPBACK = '127.0.0.1';
const RC_CREDENTIAL_BYTES = 32;
const START_TIMEOUT_MS = 8_000;
const START_RETRY_MS = 100;
// rclone waits 1.5 seconds after acknowledging core/quit before it exits.
const QUIT_TIMEOUT_MS = 3_500;
const EXIT_TIMEOUT_MS = 1_500;
const ENCRYPTED_CONFIG_MARKER = 'RCLONE_ENCRYPT_V0:';
const CONFIG_HEADER_BYTES = 256;
// Keep backend dircaches across idle periods. The rclone default is 5m.
const MANAGED_FS_CACHE_EXPIRE_DURATION = '2h';
export const TELEMETRY_POLL_INTERVAL_MS = 2_000;
export const INVENTORY_REFRESH_INTERVAL_MS = 30_000;

export function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => {
      const address = server.address();
      server.close((error) => {
        if (error || !address || typeof address === 'string') reject(error ?? new Error('Could not allocate a daemon port.'));
        else resolve(address.port);
      });
    });
  });
}

export async function configEncrypted(path: string): Promise<boolean> {
  const file = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!file) return false;
  try {
    const bytes = Buffer.alloc(CONFIG_HEADER_BYTES);
    const { bytesRead } = await file.read(bytes);
    return bytes.toString('utf8', 0, bytesRead).split(/\r?\n/).includes(ENCRYPTED_CONFIG_MARKER);
  } finally {
    await file.close();
  }
}

export function managedPaths(config = getSettings().daemon) {
  return { configPath: config.configPath || profileFile('rclone.conf'), cacheDir: config.defaultCacheDir || profileFile('cache') };
}

interface Hooks {
  log?: (entry: LogLine) => void;
  change?: () => void;
  crashed?: () => void;
  ready?: () => void;
}

interface ManagedProcess {
  child: ChildProcess;
  finished: boolean;
  ready: boolean;
  closed: Promise<void>;
}

function waitForExit(process: ManagedProcess, timeoutMs: number): Promise<void> {
  const timeout = new AbortController();
  return Promise.race([process.closed, delay(timeoutMs, undefined, { signal: timeout.signal })])
    .finally(() => timeout.abort());
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'An unexpected rclone error occurred.';

export function openDaemon(hooks: Hooks = {}) {
  const configuredEndpoint = () => argument('--rclone-endpoint') ?? (getSettings().daemon.endpoint || undefined);
  const binary = resolveRclone(getSettings().daemon.binaryPath);
  let snapshot: AppSnapshot = {
    daemon: {
      state: 'stopped', mode: configuredEndpoint() === undefined ? 'managed' : 'attached',
      hostPlatform: configuredEndpoint() === undefined ? process.platform : null,
      mountTypes: null,
      endpoint: null, pid: null, version: null, ...binary,
      configPath: null, configEncrypted: null, attached: false, error: null,
    },
    prereqs: {
      platform: process.platform, rcloneInstalled: !!binary.binaryPath,
      rcloneVersion: null, rclonePath: binary.binaryPath, mountBackend: mountBackend(),
    },
    remotes: [], remoteRevision: 0, mounts: [], stats: null, dataError: null, logs: [], jobRuns: [],
  };
  let rc: RcloneClient | undefined;
  let managed: ManagedProcess | undefined;
  let remoteFingerprint: string | undefined;
  let inventoryEpoch = 0;
  let inventoryInvalidated = false;
  let inventoryRequest: Promise<boolean> | undefined;
  let telemetryRequest: Promise<void> | undefined;
  let inventoryError: string | null = null;
  let mountsError: string | null = null;
  let telemetryError: string | null = null;
  let bandwidthError: string | null = null;
  let bandwidth: BandwidthLimit | undefined;
  let bandwidthEpoch = 0;
  let mountsEpoch = 0;
  let oldestValidMountsEpoch = 0;
  const serialize = createSerialQueue();
  const serializeBandwidth = createSerialQueue();
  const probe = (path: string | null) => {
    void localVersion(path).then((version) => {
      if (snapshot.prereqs.rclonePath === path) snapshot = { ...snapshot, prereqs: { ...snapshot.prereqs, rcloneVersion: version } };
    });
  };
  if (snapshot.daemon.mode === 'managed') probe(binary.binaryPath);

  function append(entry: LogLine): void {
    snapshot = { ...snapshot, logs: [entry, ...snapshot.logs].slice(0, LOG_CAPACITY) };
    hooks.log?.(entry);
  }

  function status(patch: Partial<AppSnapshot['daemon']>): void {
    snapshot = { ...snapshot, daemon: { ...snapshot.daemon, ...patch } };
    hooks.change?.();
  }

  function disconnected(state: 'stopped' | 'error', error: string | null, announce = true): void {
    invalidateInventory();
    bandwidthEpoch += 1;
    oldestValidMountsEpoch = ++mountsEpoch;
    telemetryRequest = undefined;
    inventoryError = mountsError = telemetryError = bandwidthError = null;
    bandwidth = undefined;
    snapshot = {
      ...snapshot, remotes: [], mounts: [], stats: null, dataError: null,
      daemon: {
        ...snapshot.daemon, state, error, attached: false, pid: null, mountTypes: null,
        hostPlatform: snapshot.daemon.mode === 'managed' ? process.platform : null,
      },
    };
    if (error) append({ ts: new Date().toISOString(), level: 'error', message: error, source: 'app' });
    if (announce) hooks.change?.();
  }

  function updateData(patch: Partial<AppSnapshot>): void {
    const dataError = [inventoryError, mountsError, telemetryError, bandwidthError].filter(Boolean).join(' ') || null;
    snapshot = { ...snapshot, ...patch, dataError };
  }

  function refreshTelemetry(): Promise<void> {
    const client = rc;
    if (!client || snapshot.daemon.state !== 'running') return Promise.resolve();
    if (telemetryRequest) return telemetryRequest;
    const request = client.stats(snapshot.daemon.hostPlatform === 'win32').then(
      (stats) => {
        if (client !== rc || request !== telemetryRequest) return;
        telemetryError = null;
        updateData({ stats: { ...stats, bwLimit: null, ...bandwidth } });
      },
      async (error: unknown) => {
        if (client !== rc || request !== telemetryRequest) return;
        if (error instanceof RcloneUnavailableError) {
          const seen = client.successCount;
          const reachable = await client.call('core/version').then(() => true, () => false);
          if (client !== rc || request !== telemetryRequest) return;
          if (!reachable) {
            if (client.successCount === seen) disconnected('error', errorMessage(error), false);
            return;
          }
        }
        telemetryError = errorMessage(error);
        updateData({});
      },
    ).finally(() => { if (telemetryRequest === request) telemetryRequest = undefined; });
    return telemetryRequest = request;
  }

  function readMounts(client: RcloneClient, platform: string | null, local: boolean) {
    return client.observeMounts(platform === 'win32')
      .then((items) => associateMounts(items, getSettings().mounts, { platform, local }))
      .then((mounts) => ({ mounts, error: null }), (error: unknown) => ({ error: errorMessage(error) }));
  }

  function mountPatch(epoch: number, result: Awaited<ReturnType<typeof readMounts>>): { mounts?: AppSnapshot['mounts'] } | undefined {
    if (epoch < oldestValidMountsEpoch) return undefined;
    oldestValidMountsEpoch = epoch;
    mountsError = result.error;
    return 'mounts' in result ? { mounts: result.mounts } : {};
  }

  async function collectInventory(client: RcloneClient): Promise<boolean> {
    const epoch = inventoryEpoch;
    const versionResult = await client.call('core/version').catch((error: unknown) => ({ error: errorMessage(error) }));
    if (client !== rc) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    if ('error' in versionResult) {
      if (snapshot.daemon.error === versionResult.error) return false;
      disconnected('error', versionResult.error, false);
      return true;
    }
    const { version, os } = versionResult;
    const reportedVersion = /^v[\w.+-]+$/.test(version) ? version : null;
    const attached = snapshot.daemon.mode === 'attached';
    const hostPlatform = !attached ? process.platform
      : os === 'windows' ? 'win32' : typeof os === 'string' && /^[a-z][a-z0-9]*$/.test(os) ? os : null;
    const limitEpoch = bandwidthEpoch;
    const mountEpoch = ++mountsEpoch;
    const [remotes, mounts, pid, paths, limit] = await Promise.allSettled([
      client.remoteInventory(hostPlatform === 'win32'),
      readMounts(client, hostPlatform, !attached),
      client.call('core/pid'), client.call('config/paths'), client.bandwidthLimit(),
    ]);
    if (client !== rc) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    const daemonPid = pid.status === 'fulfilled' ? pid.value.pid : managed?.child.pid ?? null;
    let mountTypes = snapshot.daemon.mountTypes;
    if (mountTypes === null || daemonPid !== snapshot.daemon.pid ||
      hostPlatform !== snapshot.daemon.hostPlatform || reportedVersion !== snapshot.daemon.version) {
      mountTypes = await client.mountTypes().catch(() => null);
      if (client !== rc) return false;
      if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    }

    const fingerprint = remotes.status === 'fulfilled' ? remotes.value.fingerprint : undefined;
    let inventoryChanged = fingerprint !== undefined && fingerprint !== remoteFingerprint;
    if (!attached && inventoryChanged && remoteFingerprint !== undefined) {
      inventoryChanged = await client.call('fscache/clear').then(() => true, () => false);
      if (client !== rc) return false;
      if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    }

    const wasRunning = snapshot.daemon.state === 'running';
    const child = managed;
    if (!wasRunning) append({
      ts: new Date().toISOString(), level: 'info', source: 'app',
      message: attached ? 'Attached to rclone.' : child?.ready ? 'Reconnected to managed rclone.' : 'Started managed rclone.',
    });
    const invalidated = inventoryInvalidated;
    inventoryInvalidated = false;
    if (inventoryChanged) remoteFingerprint = fingerprint;
    inventoryError = remotes.status === 'rejected' ? errorMessage(remotes.reason) : null;
    if (limitEpoch === bandwidthEpoch) {
      bandwidthError = limit.status === 'rejected' ? errorMessage(limit.reason) : null;
      if (limit.status === 'fulfilled') bandwidth = limit.value;
    }
    const previous = snapshot;
    updateData({
      ...(mounts.status === 'fulfilled' ? mountPatch(mountEpoch, mounts.value) : undefined),
      remoteRevision: snapshot.remoteRevision + Number(invalidated || inventoryChanged),
      remotes: remotes.status === 'fulfilled' ? remotes.value.remotes : invalidated ? [] : snapshot.remotes,
      stats: snapshot.stats && { ...snapshot.stats, ...bandwidth },
      daemon: {
        ...snapshot.daemon, state: 'running', version: reportedVersion, attached, hostPlatform, error: null,
        pid: daemonPid, mountTypes, configPath: paths.status === 'fulfilled' ? paths.value.config : snapshot.daemon.configPath,
      },
    });
    const changed = snapshotChanged(previous, snapshot);
    if (!wasRunning) await refreshTelemetry();
    if (client === rc && snapshot.daemon.state === 'running' && child && !child.ready) {
      child.ready = true;
      hooks.ready?.();
    }
    return changed;
  }

  function refreshInventory(): Promise<boolean> {
    if (!rc) return Promise.resolve(false);
    if (inventoryRequest) return inventoryRequest;
    const request = collectInventory(rc).finally(() => { if (inventoryRequest === request) inventoryRequest = undefined; });
    return inventoryRequest = request;
  }

  async function connect(client: RcloneClient): Promise<void> {
    rc = client;
    await refreshInventory();
    if (client === rc) hooks.change?.();
  }

  function invalidateInventory(): void {
    inventoryEpoch += 1;
    inventoryRequest = undefined;
  }

  function requireClient(): RcloneClient {
    if (!rc || snapshot.daemon.state !== 'running') throw new Error('Connect to rclone first.');
    return rc;
  }

  function launch(path: string, args: string[], env: NodeJS.ProcessEnv, lease: ConfigLease, secrets: readonly string[]): ManagedProcess {
    const child = spawn(path, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const process: ManagedProcess = { child, finished: false, ready: false, closed: Promise.resolve() };
    process.closed = new Promise((resolve) => {
      const finish = () => {
        if (process.finished) return;
        process.finished = true;
        resolve();
        try {
          if (managed !== process) return;
          managed = undefined;
          rc = undefined;
          const started = snapshot.daemon.state !== 'starting';
          disconnected('error', started ? 'The managed rclone process exited unexpectedly.' : 'The managed rclone process exited during startup.');
          if (started) hooks.crashed?.();
        } finally {
          try {
            lease.release();
          } catch { /* A later acquisition can retry lock removal. */ }
        }
      };
      child.once('close', finish);
      child.on('error', () => {
        if (child.pid === undefined) finish();
        append({ ts: new Date().toISOString(), level: 'error', source: 'app', message: 'Could not run the rclone process.' });
      });
    });
    streamDaemonLogs(child.stdout, append, secrets);
    streamDaemonLogs(child.stderr, append, secrets);
    return process;
  }

  async function stop(): Promise<void> {
    const client = rc;
    const process = managed;
    rc = undefined;
    managed = undefined;
    disconnected('stopped', null);
    status({ endpoint: null, version: null });
    if (!process || process.finished) return;
    if (client) {
      await client.call('mount/unmountall').catch((error: unknown) => {
        append({ ts: new Date().toISOString(), level: 'warn', source: 'app', message: errorMessage(error) });
      });
      await client.call('core/quit').catch(() => { /* The process can close the HTTP connection while quitting. */ });
      await waitForExit(process, QUIT_TIMEOUT_MS);
    }
    if (!process.finished) {
      process.child.kill('SIGTERM');
      await waitForExit(process, EXIT_TIMEOUT_MS);
    }
    if (!process.finished) {
      process.child.kill('SIGKILL');
      await waitForExit(process, EXIT_TIMEOUT_MS);
    }
    if (!process.finished) {
      managed = process;
      throw new Error('The rclone process did not exit.');
    }
  }

  async function start(): Promise<void> {
    if (rc || managed) return;
    const endpoint = configuredEndpoint();
    const config = getSettings().daemon;
    const binary = resolveRclone(config.binaryPath);
    snapshot = {
      ...snapshot,
      prereqs: { ...snapshot.prereqs, rcloneInstalled: !!binary.binaryPath, rclonePath: binary.binaryPath, mountBackend: mountBackend() },
    };
    if (endpoint === undefined) probe(binary.binaryPath);
    status({ state: 'starting', mode: endpoint === undefined ? 'managed' : 'attached', ...binary, error: null,
      hostPlatform: endpoint === undefined ? process.platform : null,
      configEncrypted: null, configPath: config.configPath || null });
    let pendingLease: ConfigLease | undefined;
    try {
      if (endpoint !== undefined) {
        const auth = attachedAuthFromEnvironment ?? argument('--rclone-auth');
        if (auth !== undefined && argument('--rclone-endpoint') === undefined) {
          throw new Error('Attached rclone credentials require an explicit --rclone-endpoint.');
        }
        const client = new RcloneClient(endpoint, auth);
        status({ endpoint: client.endpoint });
        await connect(client);
        return;
      }
      if (!binary.binaryPath) {
        throw new Error(config.binaryPath ? 'The custom rclone executable is unavailable.' : 'The rclone executable could not be found.');
      }
      const { cacheDir, configPath: configuredPath } = managedPaths(config);
      const lease = pendingLease = acquireConfigLease(configuredPath, 'daemon');
      const { configPath } = lease;
      await mkdir(cacheDir, { recursive: true });
      const encrypted = await configEncrypted(configPath);
      status({ configPath, configEncrypted: encrypted });
      const password = encrypted ? await readConfigPassword(configPath) : null;
      if (encrypted && !password) throw new Error('The rclone config requires its encryption password.');
      const user = randomBytes(RC_CREDENTIAL_BYTES).toString('hex');
      const pass = randomBytes(RC_CREDENTIAL_BYTES).toString('hex');
      const address = `${LOOPBACK}:${await availablePort()}`;
      const env = { ...process.env, RCLONE_RC_USER: user, RCLONE_RC_PASS: pass, RCLONE_CONFIG_PASS: password ?? '' };
      const client = new RcloneClient(`http://${address}`, `${user}:${pass}`);
      const secrets = [user, pass, ...(password ? [password] : [])];
      const child = launch(binary.binaryPath, ['rcd', '--rc-addr', address, '--config', configPath,
        '--cache-dir', cacheDir, '--use-json-log', '--log-level', 'INFO', '--ask-password=false', '--rc-no-auth=false',
        '--fs-cache-expire-duration', MANAGED_FS_CACHE_EXPIRE_DURATION], env, lease, secrets);
      managed = child;
      pendingLease = undefined;
      lease.setChildPid(child.child.pid ?? null);
      status({ endpoint: client.endpoint });
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (!child.finished && Date.now() < deadline) {
        const ready = await client.call('core/version').then(() => true, () => false);
        if (child.finished) break;
        if (ready) {
          // Force the first config load before accepting mutations.
          await client.call('config/listremotes');
          if (child.finished) break;
          if (config.bwLimit !== 'off') await client.call('core/bwlimit', { rate: config.bwLimit });
          if (child.finished) break;
          await connect(client);
          return;
        }
        await delay(START_RETRY_MS);
      }
      throw new Error(child.finished ? 'The managed rclone process exited during startup.' : 'The managed rclone daemon did not become ready.');
    } catch (error) {
      await stop();
      disconnected('error', errorMessage(error));
      throw error;
    } finally {
      pendingLease?.release();
    }
  }

  return {
    current: () => snapshot,
    async refreshLocal(): Promise<void> {
      const config = getSettings().daemon;
      const local = resolveRclone(config.binaryPath);
      const backend = mountBackend();
      const version = await localVersion(local.binaryPath);
      const path = managedPaths(config).configPath;
      const encrypted = configuredEndpoint() === undefined ? await configEncrypted(path) : null;
      const next = getSettings().daemon;
      if (next.binaryPath !== config.binaryPath || next.configPath !== config.configPath || next.endpoint !== config.endpoint) return;
      snapshot = { ...snapshot, prereqs: {
        ...snapshot.prereqs, rcloneInstalled: !!local.binaryPath, rclonePath: local.binaryPath, rcloneVersion: version, mountBackend: backend,
      } };
      if (!rc && !managed && snapshot.daemon.state !== 'starting') {
        snapshot = { ...snapshot, daemon: { ...snapshot.daemon, ...local, configPath: encrypted === null ? null : path, configEncrypted: encrypted } };
      }
    },
    isCurrentClient: (client: RcloneClient) => rc === client,
    client: requireClient,
    forRemote(name: unknown): RcloneClient {
      if (!validRemoteName(name, snapshot.daemon.hostPlatform === 'win32')
        || !snapshot.remotes.some((remote) => remote.name === name)) throw new Error('Unknown rclone remote.');
      return requireClient();
    },
    async refresh(): Promise<AppSnapshot> {
      await Promise.all([refreshInventory(), refreshTelemetry()]);
      return snapshot;
    },
    refreshInventory,
    refreshTelemetry,
    async refreshMounts(): Promise<void> {
      const { state, hostPlatform, mode } = snapshot.daemon;
      const client = rc;
      if (!client || state !== 'running') return;
      const epoch = ++mountsEpoch;
      // A mount action supersedes observations already in flight.
      oldestValidMountsEpoch = epoch;
      const mounts = await readMounts(client, hostPlatform, mode === 'managed');
      if (client !== rc) return;
      const patch = mountPatch(epoch, mounts);
      if (patch) updateData(patch);
    },
    invalidateRemoteInventory(): void {
      if (!rc || snapshot.daemon.state === 'starting') return;
      invalidateInventory();
      inventoryInvalidated = true;
    },
    async resetStats(): Promise<void> {
      const client = requireClient();
      await client.call('core/stats-reset');
      if (client !== rc) return;
      telemetryRequest = undefined;
      await refreshTelemetry();
    },
    bandwidthLimit(rate?: string): Promise<string> {
      const client = requireClient();
      if (rate === undefined) return client.bandwidthLimit().then(({ bwLimit }) => bwLimit);
      return serializeBandwidth(async () => {
        if (client !== requireClient()) throw new Error('The rclone daemon changed.');
        const epoch = bandwidthEpoch;
        const limit = await client.bandwidthLimit(rate);
        if (client !== rc || epoch !== bandwidthEpoch) throw new Error('The rclone daemon changed.');
        bandwidthEpoch += 1;
        bandwidth = limit;
        bandwidthError = null;
        updateData({ stats: snapshot.stats && { ...snapshot.stats, ...limit } });
        return limit.bwLimit;
      });
    },
    start: () => serialize(start),
    stop: () => serialize(stop),
    restart: () => serialize(async () => { await stop(); await start(); }),
    whileStopped: (action: () => Promise<void>, beforeStop?: (running: boolean) => void) => serialize(async () => {
      const running = !!managed;
      beforeStop?.(running);
      await stop();
      try {
        await action();
        const { configPath } = managedPaths();
        status({ configPath, configEncrypted: await configEncrypted(configPath) });
      } catch (error) {
        if (running) await start().catch(() => { /* Preserve the action failure when restart also fails. */ });
        throw error;
      }
      if (running) await start();
    }),
  };
}

export type RcloneSupervisor = ReturnType<typeof openDaemon>;

function snapshotChanged(previous: AppSnapshot, current: AppSnapshot): boolean {
  return previous !== current && !isDeepStrictEqual(previous, { ...current, logs: previous.logs });
}

export function createSnapshotPublisher(current: () => AppSnapshot, send: (snapshot: AppSnapshot) => void) {
  let lastPublished: AppSnapshot | undefined;
  function publish(snapshot: AppSnapshot): AppSnapshot {
    send(snapshot);
    lastPublished = snapshot;
    return snapshot;
  }
  return {
    publish: () => publish(current()),
    publishIfChanged(includeActiveTransfers = false): AppSnapshot {
      const snapshot = current();
      if (!lastPublished || (includeActiveTransfers && snapshot.stats?.transferring.length) || snapshotChanged(lastPublished, snapshot)) {
        publish(snapshot);
      }
      return snapshot;
    },
  };
}

export function startPolling(
  daemon: RcloneSupervisor,
  pollJobs: () => Promise<void>,
  publisher: Pick<ReturnType<typeof createSnapshotPublisher>, 'publishIfChanged'>,
  report: (error: unknown) => void,
): () => void {
  let stopped = false;
  let refreshingTelemetry = false;
  let pollingJobs = false;
  const inventoryTimer = setInterval(() => {
    void daemon.refreshInventory().then((changed) => {
      if (!stopped && changed) publisher.publishIfChanged();
    }).catch(report);
  }, INVENTORY_REFRESH_INTERVAL_MS);
  const telemetryTimer = setInterval(() => {
    const { state } = daemon.current().daemon;
    if (state === 'stopped' || state === 'starting') return;
    if (!refreshingTelemetry) {
      refreshingTelemetry = true;
      const refresh = state === 'error' ? daemon.refreshInventory() : daemon.refreshTelemetry();
      void refresh.then(() => {
        if (!stopped) publisher.publishIfChanged(true);
      }).catch(report).finally(() => { refreshingTelemetry = false; });
    }
    if (!pollingJobs) {
      pollingJobs = true;
      void Promise.resolve().then(pollJobs).then(() => {
        if (!stopped) publisher.publishIfChanged();
      }).catch(report).finally(() => { pollingJobs = false; });
    }
  }, TELEMETRY_POLL_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(telemetryTimer);
    clearInterval(inventoryTimer);
  };
}
