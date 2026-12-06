import type { AppSnapshot } from '@shared/ipc';
import type { DaemonScope } from '@shared/types';
import { associateMounts } from './mountIdentity';
import { RcloneUnavailableError, type BandwidthLimit, type ObservedMount, type RcloneClient, type RemoteConfigIdentity } from './rcloneClient';
import { configIdentity, readSession } from './rcloneIdentity';
import { snapshotChanged } from './rclonePolling';
import { createSerialQueue } from './serialQueue';
import { getSettings } from './settingsStore';

type DataFields = Pick<AppSnapshot, 'remotes' | 'remoteRevision' | 'mounts' | 'stats'>;
type ObservedStatus = Pick<AppSnapshot['daemon'], 'state' | 'version' | 'attached' | 'hostPlatform' | 'error' | 'pid' | 'mountTypes' | 'configPath' | 'configId' | 'sessionId'>;
type DataPatch = Partial<DataFields> & { daemon?: ObservedStatus };

interface DaemonAccess {
  current: () => AppSnapshot;
  client: () => RcloneClient | undefined;
  requireClient: () => RcloneClient;
  managedPid: () => number | null;
  managedConfigPath: () => string | null;
  probeIdentity: () => Promise<DaemonScope>;
  prepareRunning: (attached: boolean, wasRunning: boolean) => (() => void) | undefined;
  onUnavailable: (error: string) => void;
  /** Announces a snapshot change made outside a caller-awaited refresh. */
  change: () => void;
  publish: (patch: DataPatch & Pick<AppSnapshot, 'stale'>) => void;
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'An unexpected rclone error occurred.';

export function observeDaemonData({
  current, client: currentClient, requireClient, managedPid, managedConfigPath, probeIdentity, prepareRunning, onUnavailable, change, publish,
}: DaemonAccess) {
  let remoteFingerprint: string | undefined;
  let remoteConfigs = new Map<string, RemoteConfigIdentity>();
  let remoteConfigsPid: number | null = null;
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
  const serializeBandwidth = createSerialQueue();

  function reset(): Pick<AppSnapshot, 'remotes' | 'mounts' | 'stats' | 'stale'> {
    invalidateInventory();
    remoteConfigs.clear();
    remoteConfigsPid = null;
    bandwidthEpoch += 1;
    oldestValidMountsEpoch = ++mountsEpoch;
    telemetryRequest = undefined;
    inventoryError = mountsError = telemetryError = bandwidthError = null;
    bandwidth = undefined;
    return { remotes: [], mounts: [], stats: null, stale: {} };
  }

  function updateData(patch: DataPatch): void {
    const stale: AppSnapshot['stale'] = {};
    if (inventoryError) stale.remotes = inventoryError;
    if (mountsError) stale.mounts = mountsError;
    if (telemetryError) stale.stats = telemetryError;
    if (bandwidthError) stale.bandwidth = bandwidthError;
    publish({ ...patch, stale });
  }

  function refreshTelemetry(): Promise<void> {
    const client = currentClient();
    if (!client || current().daemon.state !== 'running') return Promise.resolve();
    if (telemetryRequest) return telemetryRequest;
    const request = client.stats(current().daemon.hostPlatform === 'win32').then(
      (stats) => {
        if (client !== currentClient() || request !== telemetryRequest) return;
        telemetryError = null;
        updateData({ stats: { ...stats, bwLimit: null, ...bandwidth } });
      },
      async (error: unknown) => {
        if (client !== currentClient() || request !== telemetryRequest) return;
        if (error instanceof RcloneUnavailableError) {
          const seen = client.successCount;
          const reachable = await client.call('core/version').then(() => true, () => false);
          if (client !== currentClient() || request !== telemetryRequest) return;
          if (!reachable) {
            if (client.successCount === seen) onUnavailable(errorMessage(error));
            return;
          }
        }
        telemetryError = errorMessage(error);
        updateData({});
      },
    ).finally(() => { if (telemetryRequest === request) telemetryRequest = undefined; });
    return telemetryRequest = request;
  }

  function readMounts(observed: Promise<ObservedMount[]>, platform: string | null, local: boolean, configId: string | null | Promise<string | null>) {
    return Promise.all([observed, configId])
      .then(([items, id]) => associateMounts(items, id === null ? [] : getSettings().mounts.filter((profile) => profile.configId === id), { platform, local }))
      .then((mounts) => ({ mounts, error: null }), (error: unknown) => ({ error: errorMessage(error) }));
  }

  function mountPatch(epoch: number, result: Awaited<ReturnType<typeof readMounts>>): { mounts?: AppSnapshot['mounts'] } | undefined {
    if (epoch < oldestValidMountsEpoch) return undefined;
    oldestValidMountsEpoch = epoch;
    mountsError = result.error;
    return 'mounts' in result ? { mounts: result.mounts } : {};
  }

  async function collectInventory(client: RcloneClient, retry: boolean): Promise<boolean> {
    const epoch = inventoryEpoch;
    const before = await readSession(client);
    if (client !== currentClient()) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    const versionResult = await client.call('core/version').catch((error: unknown) => ({ error: errorMessage(error) }));
    if (client !== currentClient()) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    if ('error' in versionResult) {
      if (current().daemon.error === versionResult.error) return false;
      onUnavailable(versionResult.error);
      return true;
    }
    const { version, os } = versionResult;
    const reportedVersion = /^v[\w.+-]+$/.test(version) ? version : null;
    const attached = current().daemon.mode === 'attached';
    const hostPlatform = !attached ? process.platform
      : os === 'windows' ? 'win32' : typeof os === 'string' && /^[a-z][a-z0-9]*$/.test(os) ? os : null;
    const limitEpoch = bandwidthEpoch;
    const mountEpoch = ++mountsEpoch;
    const paths = client.call('config/paths').then(({ config }) => ({
      configPath: config || null, configId: configIdentity(current().daemon.mode, managedConfigPath(), client.endpoint, config),
    })).catch(() => null);
    const [remotes, observedMounts, pid, limit] = await Promise.allSettled([
      client.remoteInventory(hostPlatform === 'win32'),
      client.observeMounts(hostPlatform === 'win32'),
      client.call('core/pid'), client.bandwidthLimit(),
    ]);
    const observedConfig = await paths;
    if (client !== currentClient()) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    const daemonPid = pid.status === 'fulfilled' ? pid.value.pid : managedPid();
    const reported = current().daemon;
    let mountTypes = reported.mountTypes;
    if (mountTypes === null || daemonPid !== reported.pid ||
      hostPlatform !== reported.hostPlatform || reportedVersion !== reported.version) {
      mountTypes = await client.mountTypes().catch(() => null);
      if (client !== currentClient()) return false;
      if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    }

    const after = await readSession(client);
    if (client !== currentClient()) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    const bracketed = !!before && before === after;
    if (!bracketed && retry) setImmediate(() => {
      if (client === currentClient() && epoch === inventoryEpoch) {
        void refreshInventory(false).then((changed) => { if (changed) change(); });
      }
    });
    if (before && after && before !== after) return false;
    // Only matching probes around the scan publish a new scope; otherwise keep the last coherent one. Scoped writes verify it live.
    const sessionId = bracketed ? after : current().daemon.sessionId;
    const config = bracketed && observedConfig ? observedConfig : { configPath: current().daemon.configPath, configId: current().daemon.configId };
    // Associate profiles with the configuration being published, not the raw probe.
    const mounts = await readMounts(observedMounts.status === 'fulfilled' ? Promise.resolve(observedMounts.value)
      : Promise.reject(observedMounts.reason), hostPlatform, !attached, config.configId);
    if (client !== currentClient()) return false;
    if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    // Another process answered at this endpoint: drop inventory carried over from the previous one.
    const replaced = current().daemon.sessionId !== null && sessionId !== current().daemon.sessionId;
    if (replaced) remoteFingerprint = undefined;

    const fingerprint = remotes.status === 'fulfilled' ? remotes.value.fingerprint : undefined;
    let inventoryChanged = fingerprint !== undefined && fingerprint !== remoteFingerprint;
    if (!attached && inventoryChanged && remoteFingerprint !== undefined) {
      inventoryChanged = await client.call('fscache/clear').then(() => true, () => false);
      if (client !== currentClient()) return false;
      if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    }

    const wasRunning = current().daemon.state === 'running';
    const markReady = prepareRunning(attached, wasRunning);
    const invalidated = inventoryInvalidated || replaced;
    inventoryInvalidated = false;
    if (replaced || config.configId !== current().daemon.configId ||
      (daemonPid !== null && remoteConfigsPid !== null && daemonPid !== remoteConfigsPid)) remoteConfigs.clear();
    remoteConfigsPid = daemonPid ?? remoteConfigsPid;
    if (remotes.status === 'fulfilled') {
      const { configs } = remotes.value;
      for (const [name, config] of remoteConfigs) {
        if (configs.get(name)?.fingerprint === config.fingerprint) configs.set(name, config);
      }
      remoteConfigs = configs;
    }
    if (inventoryChanged) remoteFingerprint = fingerprint;
    inventoryError = remotes.status === 'rejected' ? errorMessage(remotes.reason) : null;
    if (limitEpoch === bandwidthEpoch) {
      bandwidthError = limit.status === 'rejected' ? errorMessage(limit.reason) : null;
      if (limit.status === 'fulfilled') bandwidth = limit.value;
    }
    const previous = current();
    const mountUpdate = mountPatch(mountEpoch, mounts);
    if (replaced) oldestValidMountsEpoch = Math.max(oldestValidMountsEpoch, mountEpoch);
    updateData({
      mounts: mountUpdate?.mounts ?? (replaced ? [] : config.configId === previous.daemon.configId
        ? previous.mounts : previous.mounts.map((mount) => ({ ...mount, profileId: null }))),
      remoteRevision: previous.remoteRevision + Number(invalidated || inventoryChanged),
      remotes: remotes.status === 'fulfilled' ? remotes.value.remotes : invalidated ? [] : previous.remotes,
      stats: previous.stats && { ...previous.stats, ...bandwidth },
      daemon: {
        state: 'running', version: reportedVersion, attached, hostPlatform, error: null,
        pid: daemonPid, mountTypes, ...config, sessionId,
      },
    });
    const changed = snapshotChanged(previous, current());
    if (!wasRunning) await refreshTelemetry();
    // Startup hooks (auto-mount) wait for a verified session.
    if (client === currentClient() && current().daemon.state === 'running' && current().daemon.sessionId !== null) markReady?.();
    return changed;
  }

  function refreshInventory(retry = true): Promise<boolean> {
    const client = currentClient();
    if (!client) return Promise.resolve(false);
    if (inventoryRequest) return inventoryRequest;
    const request = collectInventory(client, retry).finally(() => { if (inventoryRequest === request) inventoryRequest = undefined; });
    return inventoryRequest = request;
  }

  function invalidateInventory(): void {
    inventoryEpoch += 1;
    inventoryRequest = undefined;
  }

  return {
    reset,
    remoteInventoryEpoch: () => inventoryEpoch,
    remoteConfigIdentity: (name: string) => remoteConfigs.get(name),
    async refresh(): Promise<AppSnapshot> {
      await Promise.all([refreshInventory(), refreshTelemetry()]);
      return current();
    },
    refreshInventory: () => refreshInventory(),
    refreshTelemetry,
    async refreshMounts(): Promise<void> {
      const { state, hostPlatform, mode } = current().daemon;
      const client = currentClient();
      if (!client || state !== 'running') return;
      const epoch = ++mountsEpoch;
      // A mount action supersedes observations already in flight.
      oldestValidMountsEpoch = epoch;
      const identity = probeIdentity().catch(() => null);
      const mounts = await readMounts(client.observeMounts(hostPlatform === 'win32'), hostPlatform, mode === 'managed', identity.then((verified) => verified?.configId ?? null));
      const verified = await identity;
      if (client !== currentClient()) return;
      // The published identity is stale: a full refresh replaces the inventory. Unverified reads associate no profiles.
      const published = current().daemon;
      if (verified && (verified.sessionId !== published.sessionId || verified.configId !== published.configId)) {
        void refreshInventory();
        return;
      }
      const patch = mountPatch(epoch, mounts);
      if (patch) updateData(patch);
    },
    invalidateRemoteInventory(): void {
      if (!currentClient() || current().daemon.state === 'starting') return;
      invalidateInventory();
      inventoryInvalidated = true;
    },
    async resetStats(): Promise<void> {
      const client = requireClient();
      await client.call('core/stats-reset');
      if (client !== currentClient()) return;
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
        if (client !== currentClient() || epoch !== bandwidthEpoch) throw new Error('The rclone daemon changed.');
        bandwidthEpoch += 1;
        bandwidth = limit;
        bandwidthError = null;
        const { stats } = current();
        updateData({ stats: stats && { ...stats, ...limit } });
        return limit.bwLimit;
      });
    },
  };
}
