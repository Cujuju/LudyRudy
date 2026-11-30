import type { AppSnapshot } from '@shared/ipc';
import { associateMounts } from './mountIdentity';
import { RcloneUnavailableError, type BandwidthLimit, type RcloneClient } from './rcloneClient';
import { snapshotChanged } from './rclonePolling';
import { createSerialQueue } from './serialQueue';
import { getSettings } from './settingsStore';

type DataFields = Pick<AppSnapshot, 'remotes' | 'remoteRevision' | 'mounts' | 'stats'>;
type ObservedStatus = Pick<AppSnapshot['daemon'], 'state' | 'version' | 'attached' | 'hostPlatform' | 'error' | 'pid' | 'mountTypes' | 'configPath'>;
type DataPatch = Partial<DataFields> & { daemon?: ObservedStatus };

interface DaemonAccess {
  current: () => AppSnapshot;
  client: () => RcloneClient | undefined;
  requireClient: () => RcloneClient;
  managedPid: () => number | null;
  prepareRunning: (attached: boolean, wasRunning: boolean) => (() => void) | undefined;
  onUnavailable: (error: string) => void;
  publish: (patch: DataPatch & Pick<AppSnapshot, 'dataError'>) => void;
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'An unexpected rclone error occurred.';

export function observeDaemonData({
  current, client: currentClient, requireClient, managedPid, prepareRunning, onUnavailable, publish,
}: DaemonAccess) {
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
  const serializeBandwidth = createSerialQueue();

  function reset(): Pick<AppSnapshot, 'remotes' | 'mounts' | 'stats' | 'dataError'> {
    invalidateInventory();
    bandwidthEpoch += 1;
    oldestValidMountsEpoch = ++mountsEpoch;
    telemetryRequest = undefined;
    inventoryError = mountsError = telemetryError = bandwidthError = null;
    bandwidth = undefined;
    return { remotes: [], mounts: [], stats: null, dataError: null };
  }

  function updateData(patch: DataPatch): void {
    const dataError = [inventoryError, mountsError, telemetryError, bandwidthError].filter(Boolean).join(' ') || null;
    publish({ ...patch, dataError });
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
    const [remotes, mounts, pid, paths, limit] = await Promise.allSettled([
      client.remoteInventory(hostPlatform === 'win32'),
      readMounts(client, hostPlatform, !attached),
      client.call('core/pid'), client.call('config/paths'), client.bandwidthLimit(),
    ]);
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

    const fingerprint = remotes.status === 'fulfilled' ? remotes.value.fingerprint : undefined;
    let inventoryChanged = fingerprint !== undefined && fingerprint !== remoteFingerprint;
    if (!attached && inventoryChanged && remoteFingerprint !== undefined) {
      inventoryChanged = await client.call('fscache/clear').then(() => true, () => false);
      if (client !== currentClient()) return false;
      if (epoch !== inventoryEpoch) return inventoryRequest ?? false;
    }

    const wasRunning = current().daemon.state === 'running';
    const markReady = prepareRunning(attached, wasRunning);
    const invalidated = inventoryInvalidated;
    inventoryInvalidated = false;
    if (inventoryChanged) remoteFingerprint = fingerprint;
    inventoryError = remotes.status === 'rejected' ? errorMessage(remotes.reason) : null;
    if (limitEpoch === bandwidthEpoch) {
      bandwidthError = limit.status === 'rejected' ? errorMessage(limit.reason) : null;
      if (limit.status === 'fulfilled') bandwidth = limit.value;
    }
    const previous = current();
    updateData({
      ...(mounts.status === 'fulfilled' ? mountPatch(mountEpoch, mounts.value) : undefined),
      remoteRevision: previous.remoteRevision + Number(invalidated || inventoryChanged),
      remotes: remotes.status === 'fulfilled' ? remotes.value.remotes : invalidated ? [] : previous.remotes,
      stats: previous.stats && { ...previous.stats, ...bandwidth },
      daemon: {
        state: 'running', version: reportedVersion, attached, hostPlatform, error: null,
        pid: daemonPid, mountTypes, configPath: paths.status === 'fulfilled' ? paths.value.config : previous.daemon.configPath,
      },
    });
    const changed = snapshotChanged(previous, current());
    if (!wasRunning) await refreshTelemetry();
    if (client === currentClient() && current().daemon.state === 'running') markReady?.();
    return changed;
  }

  function refreshInventory(): Promise<boolean> {
    const client = currentClient();
    if (!client) return Promise.resolve(false);
    if (inventoryRequest) return inventoryRequest;
    const request = collectInventory(client).finally(() => { if (inventoryRequest === request) inventoryRequest = undefined; });
    return inventoryRequest = request;
  }

  function invalidateInventory(): void {
    inventoryEpoch += 1;
    inventoryRequest = undefined;
  }

  return {
    reset,
    async refresh(): Promise<AppSnapshot> {
      await Promise.all([refreshInventory(), refreshTelemetry()]);
      return current();
    },
    refreshInventory,
    refreshTelemetry,
    async refreshMounts(): Promise<void> {
      const { state, hostPlatform, mode } = current().daemon;
      const client = currentClient();
      if (!client || state !== 'running') return;
      const epoch = ++mountsEpoch;
      // A mount action supersedes observations already in flight.
      oldestValidMountsEpoch = epoch;
      const mounts = await readMounts(client, hostPlatform, mode === 'managed');
      if (client !== currentClient()) return;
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
