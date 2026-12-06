import { open } from 'node:fs/promises';
import { profileFile } from './paths';
import { getSettings } from './settingsStore';

export const LOOPBACK = '127.0.0.1';
const ENCRYPTED_CONFIG_MARKER = 'RCLONE_ENCRYPT_V0:';
const CONFIG_HEADER_BYTES = 256;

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
