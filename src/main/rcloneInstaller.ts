import { rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RcloneUpdate } from '@shared/types';
import { argument, managedBinary, managedVersions } from './paths';
import { localVersion } from './prereqs';
import { downloadRclone, hostTarget, rcloneRelease } from './rcloneRelease';
import { isNewerVersion } from './rcloneVersion';
import { getSettings } from './settingsStore';

function usesManagedBinary() {
  const { endpoint, binaryPath } = getSettings().daemon;
  return argument('--rclone-endpoint') === undefined && !endpoint && !binaryPath;
}

// Prune only at launch, after any daemon using the previous executable has exited.
export function needsRcloneInstall(): boolean {
  if (!usesManagedBinary()) return false;
  const [installed, ...older] = managedVersions();
  for (const version of older) {
    const file = managedBinary(version);
    void unlink(file).then(() => rmdir(dirname(file))).catch((error) => console.warn('[rclone]', error));
  }
  return !installed;
}

export async function installRclone(progress: (update: RcloneUpdate) => void): Promise<RcloneUpdate> {
  if (!usesManagedBinary()) throw new Error('Only the LudyRudy copy of rclone can be updated.');
  progress({ state: 'checking' });
  const release = await rcloneRelease();
  const [installed] = managedVersions();
  if (installed && !isNewerVersion(installed, release.version)) return { state: 'current', version: installed };
  progress({ state: 'downloading' });
  await downloadRclone(release, hostTarget, managedBinary(release.version), localVersion);
  return { state: 'installed', version: release.version };
}
