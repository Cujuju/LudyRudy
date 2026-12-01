import type { AppSnapshot } from '@shared/ipc';
import type { DaemonScope, DaemonStatus } from '@shared/types';
import { resolveCanonicalConfigPath } from './configLock';
import type { RcloneClient } from './rcloneClient';

const SCOPE_CHANGED = 'The rclone daemon changed. Reopen this view and try again.';

export function requireSavedConfig({ configId }: DaemonScope): string {
  if (configId === null) throw new Error('This rclone daemon has no saved configuration to bind to.');
  return configId;
}

export function configIdentity(
  mode: DaemonStatus['mode'], canonicalManagedPath: string | null, endpoint: string | null, reportedConfigPath: string | null,
): string | null {
  if (!reportedConfigPath) return null;
  if (mode === 'managed') {
    const path = reportedConfigPath === canonicalManagedPath ? canonicalManagedPath : resolveCanonicalConfigPath(reportedConfigPath);
    return `managed:${path}`;
  }
  return endpoint ? `attached:${JSON.stringify([endpoint, reportedConfigPath])}` : null;
}

export function configHost(configId: string | null): string | null {
  if (configId?.startsWith('managed:')) return 'managed';
  if (!configId?.startsWith('attached:')) return null;
  const [endpoint] = JSON.parse(configId.slice('attached:'.length)) as [string, string];
  return `attached:${endpoint}`;
}

/** The daemon's per-process session ID, or undefined when the probe fails. */
export function readSession(client: RcloneClient): Promise<string | undefined> {
  return client.call('job/list').then(({ executeId }) => executeId, () => undefined);
}

interface IdentityAccess {
  current: () => AppSnapshot;
  client: () => RcloneClient | undefined;
  requireClient: () => RcloneClient;
  managedConfigPath: () => string | null;
}

export function openIdentity({ current, client: currentClient, requireClient, managedConfigPath }: IdentityAccess) {
  // Residual: RC has no write precondition, so config/setpath or a same-endpoint replacement after this probe can still race the following write.
  async function probe(): Promise<DaemonScope> {
    const client = requireClient();
    const { mode } = current().daemon;
    const managedPath = managedConfigPath();
    const { executeId: sessionId } = await client.call('job/list');
    const { config } = await client.call('config/paths');
    const { executeId } = await client.call('job/list');
    if (!sessionId || !executeId) throw new Error('Could not verify the rclone configuration and session.');
    if (client !== currentClient() || current().daemon.state !== 'running' || sessionId !== executeId) throw new Error(SCOPE_CHANGED);
    return { sessionId, configId: configIdentity(mode, managedPath, client.endpoint, config) };
  }

  return {
    probe,
    async verify() {
      const identity = await probe();
      return { ...identity, configId: requireSavedConfig(identity) };
    },
    async require(expected: DaemonScope | null): Promise<DaemonScope> {
      if (!expected) throw new Error(SCOPE_CHANGED);
      const identity = await probe();
      if (expected.sessionId !== identity.sessionId || expected.configId !== identity.configId) throw new Error(SCOPE_CHANGED);
      return identity;
    },
  };
}
