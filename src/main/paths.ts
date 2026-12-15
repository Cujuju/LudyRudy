import { app } from 'electron';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { DaemonStatus } from '@shared/types';
import { binaryName, hostTarget } from './rcloneRelease';
import { isNewerVersion, parseStableSemver } from './rcloneVersion';

export function argument(name: string): string | undefined {
  const index = process.argv.findIndex((value) => value === name || value.startsWith(`${name}=`));
  if (index < 0) return undefined;
  const value = process.argv[index]!;
  const next = process.argv[index + 1];
  return value === name ? next?.startsWith('--') ? '' : next ?? '' : value.slice(name.length + 1);
}

const resource = (name: string) => join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), name);
export const appIconPath = () => resource('icon.png');
export const profileFile = (name: string) => join(app.getPath('userData'), name);

function executable(file: string): boolean {
  try {
    accessSync(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const rcloneDirectory = () => profileFile(join('rclone', hostTarget));
export const managedBinary = (version: string) => join(rcloneDirectory(), version, binaryName());

export function managedVersions(): string[] {
  try {
    return readdirSync(rcloneDirectory(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('v') && parseStableSemver(entry.name))
      .map(({ name }) => name).filter((version) => executable(managedBinary(version)))
      .sort((a, b) => isNewerVersion(a, b) ? 1 : -1);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[rclone]', error);
    return [];
  }
}

export function resolveRclone(override: string): { binaryPath: DaemonStatus['binaryPath']; binarySource: DaemonStatus['binarySource'] } {
  const name = binaryName();
  if (override) {
    return isAbsolute(override) && executable(override)
      ? { binaryPath: override, binarySource: 'override' }
      : { binaryPath: null, binarySource: 'missing' };
  }
  const [version] = managedVersions();
  if (version) return { binaryPath: managedBinary(version), binarySource: 'managed' };
  const binaryPath = (process.env.PATH ?? '').split(delimiter).map((dir) => dir.replace(/^"|"$/g, ''))
    .filter(isAbsolute).map((dir) => join(dir, name)).find(executable);
  return binaryPath ? { binaryPath, binarySource: 'path' } : { binaryPath: null, binarySource: 'missing' };
}
