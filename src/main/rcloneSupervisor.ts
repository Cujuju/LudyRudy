import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { AppSnapshot } from '@shared/ipc';
import { LOG_CAPACITY, type LogLine, type RcloneUpdate } from '@shared/types';
import { acquireConfigLease, type ConfigLease } from './configLock';
import { argument, resolveRclone } from './paths';
import { localVersion, mountBackend } from './prereqs';
import { RcloneClient, validRemoteName } from './rcloneClient';
import { configEncrypted, LOOPBACK, managedPaths } from './rcloneDaemonPaths';
import { installRclone } from './rcloneInstaller';
import { openIdentity } from './rcloneIdentity';
import { launchManagedProcess, waitForExit, type ManagedProcess } from './rcloneManagedProcess';
import { errorMessage, observeDaemonData } from './rcloneObservation';
import { getSettings, readConfigPassword } from './settingsStore';
import { createSerialQueue } from './serialQueue';

export { configEncrypted, managedPaths } from './rcloneDaemonPaths';
export { configIdentity, requireSavedConfig } from './rcloneIdentity';
export { errorMessage } from './rcloneObservation';
export { createSnapshotPublisher, INVENTORY_REFRESH_INTERVAL_MS, startPolling, TELEMETRY_POLL_INTERVAL_MS } from './rclonePolling';

const ATTACHED_AUTH_ENV = 'LUDYRUDY_RCLONE_AUTH';
const attachedAuthFromEnvironment = process.env[ATTACHED_AUTH_ENV];
delete process.env[ATTACHED_AUTH_ENV];

const RC_CREDENTIAL_BYTES = 32;
const START_TIMEOUT_MS = 8_000;
const WINDOWS_START_TIMEOUT_MS = 30_000;
const START_RETRY_MS = 100;
const START_EXIT_ERROR = 'The managed rclone process exited during startup.';
// rclone waits 1.5 seconds after acknowledging core/quit before it exits.
const QUIT_TIMEOUT_MS = 3_500;
// Keep backend dircaches across idle periods. The rclone default is 5m.
const MANAGED_FS_CACHE_EXPIRE_DURATION = '2h';
const EXIT_TIMEOUT_MS = 1_500;

export interface ManagedReady {
  client: RcloneClient;
  sessionId: string;
  signal: AbortSignal;
}

interface Hooks {
  log?: (entry: LogLine) => void;
  change?: () => void;
  crashed?: () => void;
  ready?: (event: ManagedReady) => void;
}

export function openDaemon(hooks: Hooks = {}, startup: { timeoutMs?: number } = {}) {
  const timeoutMs = startup.timeoutMs ?? (process.platform === 'win32' ? WINDOWS_START_TIMEOUT_MS : START_TIMEOUT_MS);
  const configuredEndpoint = () => argument('--rclone-endpoint') ?? (getSettings().daemon.endpoint || undefined);
  const binary = resolveRclone(getSettings().daemon.binaryPath);
  let snapshot: AppSnapshot = {
    daemon: {
      state: 'stopped', mode: configuredEndpoint() === undefined ? 'managed' : 'attached',
      hostPlatform: configuredEndpoint() === undefined ? process.platform : null,
      mountTypes: null,
      endpoint: null, pid: null, version: null, ...binary,
      configPath: null, configId: null, sessionId: null, configEncrypted: null, attached: false, error: null,
    },
    prereqs: {
      platform: process.platform, rcloneInstalled: !!binary.binaryPath,
      rcloneVersion: null, rclonePath: binary.binaryPath, mountBackend: mountBackend(),
    },
    remotes: [], remoteRevision: 0, mounts: [], stats: null, stale: {}, logs: [], jobRuns: [],
  };
  let rc: RcloneClient | undefined;
  let managed: ManagedProcess | undefined;
  const serialize = createSerialQueue();
  const identity = openIdentity({ current: () => snapshot, client: () => rc, requireClient, managedConfigPath: () => managed?.configPath ?? null });
  const data = observeDaemonData({
    current: () => snapshot,
    client: () => rc,
    requireClient,
    managedPid: () => managed?.child.pid ?? null,
    managedConfigPath: () => managed?.configPath ?? null,
    probeIdentity: identity.probe,
    change: () => hooks.change?.(),
    prepareRunning,
    onUnavailable: (error) => disconnected('error', error, false),
    publish: ({ daemon, ...patch }) => {
      snapshot = { ...snapshot, ...patch, ...(daemon && { daemon: { ...snapshot.daemon, ...daemon } }) };
    },
  });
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
    snapshot = {
      ...snapshot, ...data.reset(),
      daemon: {
        ...snapshot.daemon, state, error, attached: false, pid: null, mountTypes: null, configId: null, sessionId: null,
        hostPlatform: snapshot.daemon.mode === 'managed' ? process.platform : null,
      },
    };
    if (error) append({ ts: new Date().toISOString(), level: 'error', message: error, source: 'app' });
    if (announce) hooks.change?.();
  }

  function prepareRunning(attached: boolean, wasRunning: boolean): (() => void) | undefined {
    const child = managed;
    const client = rc;
    if (!wasRunning) append({
      ts: new Date().toISOString(), level: 'info', source: 'app',
      message: attached ? 'Attached to rclone.' : child?.ready ? 'Reconnected to managed rclone.' : 'Started managed rclone.',
    });
    if (!child || !client) return undefined;
    return () => {
      const { sessionId } = snapshot.daemon;
      const { signal } = child.readyAbort;
      if (child.ready || client !== rc || sessionId === null || signal.aborted) return;
      child.ready = true;
      hooks.ready?.({ client, sessionId, signal });
    };
  }

  async function connect(client: RcloneClient): Promise<void> {
    rc = client;
    await data.refreshInventory();
    if (client === rc) hooks.change?.();
  }

  function requireClient(): RcloneClient {
    if (!rc || snapshot.daemon.state !== 'running') throw new Error('Connect to rclone first.');
    return rc;
  }

  function processClosed(process: ManagedProcess): void {
    process.readyAbort.abort();
    if (managed !== process) return;
    managed = undefined;
    rc = undefined;
    const started = snapshot.daemon.state !== 'starting';
    disconnected('error', started ? 'The managed rclone process exited unexpectedly.' : START_EXIT_ERROR);
    if (started) hooks.crashed?.();
  }

  async function stop(): Promise<void> {
    const client = rc;
    const process = managed;
    process?.readyAbort.abort();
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
    let config = getSettings().daemon;
    let binary = resolveRclone(config.binaryPath);
    snapshot = {
      ...snapshot,
      prereqs: { ...snapshot.prereqs, rcloneInstalled: !!binary.binaryPath, rclonePath: binary.binaryPath, mountBackend: mountBackend() },
    };
    if (endpoint === undefined) probe(binary.binaryPath);
    status({ state: 'starting', mode: endpoint === undefined ? 'managed' : 'attached', ...binary, error: null, endpoint: null,
      hostPlatform: endpoint === undefined ? process.platform : null,
      configEncrypted: null, configPath: config.configPath || null });
    let pendingLease: ConfigLease | undefined;
    let startupError: Error | undefined;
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
      if (!binary.binaryPath && !config.binaryPath) {
        await updateRclone();
        config = getSettings().daemon;
        if (configuredEndpoint() !== undefined || config.binaryPath) throw new Error('Daemon settings changed. Restart rclone to apply them.');
        binary = resolveRclone(config.binaryPath);
        status(binary);
      }
      if (!binary.binaryPath) {
        throw new Error(config.binaryPath ? 'The custom rclone executable is unavailable.' : 'The rclone executable could not be found.');
      }
      const { cacheDir, configPath: configuredPath } = managedPaths(config);
      const lease = pendingLease = await acquireConfigLease(configuredPath, 'daemon');
      const { configPath } = lease;
      await mkdir(cacheDir, { recursive: true });
      const encrypted = await configEncrypted(configPath);
      status({ configPath, configEncrypted: encrypted });
      const password = encrypted ? await readConfigPassword(configPath) : null;
      if (encrypted && !password) throw new Error('The rclone config requires its encryption password.');
      const user = randomBytes(RC_CREDENTIAL_BYTES).toString('hex');
      const pass = randomBytes(RC_CREDENTIAL_BYTES).toString('hex');
      const env = { ...process.env, RCLONE_RC_USER: user, RCLONE_RC_PASS: pass, RCLONE_CONFIG_PASS: password ?? '' };
      const secrets = [user, pass, ...(password ? [password] : [])];
      const controller = new AbortController();
      const startupSignal = controller.signal;
      let starting = true;
      const child = launchManagedProcess(binary.binaryPath, ['rcd', '--rc-addr', `${LOOPBACK}:0`, '--config', configPath,
        '--cache-dir', cacheDir, '--log-file=', '--log-systemd=false', '--syslog=false',
        '--use-json-log', '--log-level', 'INFO', '--ask-password=false', '--rc-no-auth=false',
        '--fs-cache-expire-duration', MANAGED_FS_CACHE_EXPIRE_DURATION], env, lease, secrets, append, (process) => {
        if (starting) {
          rc = undefined;
          controller.abort();
        } else processClosed(process);
      });
      managed = child;
      pendingLease = undefined;
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        lease.setChildPid(child.child.pid ?? null);
        startupSignal.throwIfAborted();
        const aborted = new Promise<never>((_, reject) => {
          startupSignal.addEventListener('abort', () => reject(startupSignal.reason), { once: true });
        });
        const discoveredEndpoint = await Promise.race([child.endpoint, aborted]);
        startupSignal.throwIfAborted();
        if (discoveredEndpoint === null) throw new Error(START_EXIT_ERROR);
        const client = new RcloneClient(discoveredEndpoint, `${user}:${pass}`);
        status({ endpoint: client.endpoint });
        for (;;) {
          startupSignal.throwIfAborted();
          const ready = await client.callWithSignal('core/version', startupSignal).then(() => true, () => false);
          if (ready) break;
          await delay(START_RETRY_MS, undefined, { signal: startupSignal });
        }
        // Force the first config load before accepting mutations.
        startupSignal.throwIfAborted();
        await client.callWithSignal('config/listremotes', startupSignal);
        if (config.bwLimit !== 'off') await client.callWithSignal('core/bwlimit', startupSignal, { rate: config.bwLimit });
        startupSignal.throwIfAborted();
        clearTimeout(timeout);
        await Promise.race([connect(client), aborted]);
        startupSignal.throwIfAborted();
      } catch (error) {
        if (!startupSignal.aborted) throw error;
        startupError = new Error(child.finished ? START_EXIT_ERROR : 'The managed rclone daemon did not become ready.');
        throw startupError;
      } finally {
        starting = false;
        clearTimeout(timeout);
      }
    } catch (error) {
      await stop().catch((cleanupError: unknown) => {
        if (!startupError) throw cleanupError;
        startupError.cause = cleanupError;
      });
      disconnected('error', errorMessage(error));
      throw error;
    } finally {
      pendingLease?.release();
    }
  }

  let pendingInstall: Promise<void> | undefined;
  function setUpdate(rcloneUpdate: RcloneUpdate) {
    snapshot = { ...snapshot, prereqs: { ...snapshot.prereqs, rcloneUpdate } };
    hooks.change?.();
  }

  function updateRclone() {
    return pendingInstall ??= runInstall().finally(() => { pendingInstall = undefined; });
  }

  async function runInstall() {
    try {
      const result = await installRclone(setUpdate);
      const local = resolveRclone(getSettings().daemon.binaryPath);
      if (result.state === 'installed' && local.binarySource === 'managed') {
        snapshot = { ...snapshot, prereqs: {
          ...snapshot.prereqs, rcloneInstalled: true, rclonePath: local.binaryPath, rcloneVersion: result.version,
        } };
        if (!rc && !managed) snapshot = { ...snapshot, daemon: { ...snapshot.daemon, ...local } };
      }
      setUpdate(result);
    } catch (error) {
      setUpdate({ state: 'error', message: errorMessage(error) });
      throw error;
    }
  }

  return {
    current: () => snapshot,
    logInfo(message: string): void {
      append({ ts: new Date().toISOString(), level: 'info', message, source: 'app' });
    },
    verifyIdentity: identity.verify,
    requireScope: identity.require,
    async refreshLocal(): Promise<void> {
      const config = getSettings().daemon;
      const local = resolveRclone(config.binaryPath);
      const backend = mountBackend();
      const version = await localVersion(local.binaryPath);
      const path = managedPaths(config).configPath;
      const encrypted = configuredEndpoint() === undefined ? await configEncrypted(path) : null;
      const next = getSettings().daemon;
      if (next.binaryPath !== config.binaryPath || next.configPath !== config.configPath || next.endpoint !== config.endpoint
        || resolveRclone(next.binaryPath).binaryPath !== local.binaryPath) return;
      snapshot = { ...snapshot, prereqs: {
        ...snapshot.prereqs, rcloneInstalled: !!local.binaryPath, rclonePath: local.binaryPath, rcloneVersion: version, mountBackend: backend,
      } };
      if (!rc && !managed && snapshot.daemon.state !== 'starting') {
        snapshot = { ...snapshot, daemon: { ...snapshot.daemon, ...local, configPath: encrypted === null ? null : path, configEncrypted: encrypted } };
      }
    },
    updateRclone,
    isCurrentClient: (client: RcloneClient) => rc === client,
    managedProcess: () => managed !== undefined,
    client: requireClient,
    forRemote(name: unknown): RcloneClient {
      if (!validRemoteName(name, snapshot.daemon.hostPlatform === 'win32')
        || !snapshot.remotes.some((remote) => remote.name === name)) throw new Error('Unknown rclone remote.');
      return requireClient();
    },
    remoteInventoryEpoch: data.remoteInventoryEpoch,
    remoteConfigIdentity: data.remoteConfigIdentity,
    refresh: data.refresh,
    refreshInventory: data.refreshInventory,
    refreshTelemetry: data.refreshTelemetry,
    refreshMounts: data.refreshMounts,
    invalidateRemoteInventory: data.invalidateRemoteInventory,
    resetStats: data.resetStats,
    bandwidthLimit: data.bandwidthLimit,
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
