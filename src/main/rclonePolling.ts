import { isDeepStrictEqual } from 'node:util';
import type { AppSnapshot } from '@shared/ipc';
import type { RcloneSupervisor } from './rcloneSupervisor';

export const TELEMETRY_POLL_INTERVAL_MS = 2_000;
export const INVENTORY_REFRESH_INTERVAL_MS = 30_000;

export function snapshotChanged(previous: AppSnapshot, current: AppSnapshot): boolean {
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
