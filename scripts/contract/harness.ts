import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { RemoteParameters } from '../../src/shared/types';
import { RcloneClient, remoteFs } from '../../src/main/rcloneClient';
import { openDaemon } from '../../src/main/rcloneSupervisor';
import { openRemotes } from '../../src/main/remoteService';
import { updateSettings } from '../../src/main/settingsStore';
import { startDemoRclone } from '../demo/server.mts';

const passwords = new Map<string, string>();
export const electronFixture = {
  profile: '',
  async encrypt(value: string) {
    const key = randomUUID();
    passwords.set(key, value);
    return Buffer.from(key);
  },
  async decrypt(value: Buffer) {
    const result = passwords.get(value.toString());
    if (result === undefined) throw new Error('Unknown test key store entry.');
    return { result };
  },
};

export const PINNED_VERSION = 'v1.76.0';
const binaryName = process.platform === 'win32' ? 'rclone.exe' : 'rclone';
const binaryPath = resolve(import.meta.dirname, '../../resources/bin', `${process.platform}-${process.arch}`, binaryName);
export const hasPinnedBinary = existsSync(binaryPath);
export const MEMORY_REMOTE = 'contract-memory';
export const MEMORY_FS = remoteFs(MEMORY_REMOTE);
export const BUCKET = 'contract-bucket';
export const CRYPT_REMOTE = 'contract-vault';
export const WRITE_OPTIONS = { obscure: true, nonInteractive: true };

export const SEEDS = {
  original: { path: 'schedule.pdf', bytes: 850_000 },
  replacement: { path: 'Documents/field-notes.txt', bytes: 12_000 },
};
type Seed = keyof typeof SEEDS;

export interface ContractTarget {
  rc: RcloneClient;
  configPath: string;
  cacheDir?: string;
  localDir: string;
  daemon?: ReturnType<typeof openDaemon>;
  seedFile: (remote: string, path: string, seed?: Seed) => Promise<void>;
  close: () => Promise<void>;
}

export function createConfig(rc: RcloneClient, name: string, type: string, parameters: RemoteParameters = {}) {
  return rc.call('config/create', { name, type, parameters, opt: WRITE_OPTIONS });
}

export function remoteService(rc: RcloneClient) {
  return openRemotes({
    client: () => rc, isCurrentClient: (client) => client === rc, platform: () => process.platform,
    references: () => ({ profiles: [], jobs: [], configId: null }),
  }, {
    token: () => { throw new Error('RC contract tests cannot authorize against a cloud provider.'); },
  });
}

export function createCrypt(rc: RcloneClient, password = randomUUID()) {
  return remoteService(rc).createCryptRemote({
    name: CRYPT_REMOTE, targetRemote: MEMORY_REMOTE, targetPath: BUCKET, password,
    filenameEncryption: 'standard', directoryNameEncryption: true,
  });
}

export function copyRequest(srcFs: string, srcRemote: string, dstFs: string, dstRemote: string) {
  return { srcFs, srcRemote, dstFs, dstRemote };
}

export async function startRealTarget(): Promise<ContractTarget> {
  if (!hasPinnedBinary) throw new Error(`Missing pinned rclone at ${binaryPath}. Run pnpm rclone:fetch.`);

  const directory = await mkdtemp(join(await realpath(tmpdir()), 'ludyrudy-rc-'));
  electronFixture.profile = directory;
  const configPath = join(directory, 'rclone.conf');
  const cacheDir = join(directory, 'cache');
  const localDir = join(directory, 'local');
  let daemon: ReturnType<typeof openDaemon> | undefined;
  const close = async () => {
    try {
      await daemon?.stop();
    } finally {
      vi.unstubAllEnvs();
      passwords.clear();
      await rm(directory, { recursive: true, force: true });
    }
  };

  try {
    for (const key of Object.keys(process.env)) {
      if (/^RCLONE_/i.test(key) && key !== 'RCLONE_CONTRACT_REQUIRED') vi.stubEnv(key, undefined);
    }
    await mkdir(join(localDir, 'Documents'), { recursive: true });
    await Promise.all(Object.values(SEEDS).map(({ path, bytes }) => writeFile(join(localDir, path), Buffer.alloc(bytes))));
    updateSettings({ daemon: { ...DEFAULT_SETTINGS.daemon, binaryPath, configPath, defaultCacheDir: cacheDir } });
    daemon = openDaemon();
    await daemon.start();
    const rc = daemon.client();
    return {
      rc, configPath, cacheDir, localDir, daemon, close,
      async seedFile(remote, path, seed = 'original') {
        await rc.call('operations/copyfile', copyRequest(localDir, SEEDS[seed].path, remoteFs(remote), path));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function startFakeTarget(): Promise<ContractTarget> {
  const directory = await mkdtemp(join(tmpdir(), 'ludyrudy-demo-rc-'));
  let demo: Awaited<ReturnType<typeof startDemoRclone>> | undefined;
  const close = async () => {
    try {
      await demo?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };

  try {
    demo = await startDemoRclone();
    const rc = new RcloneClient(demo.endpoint, demo.auth);
    return {
      rc, configPath: '/demo/rclone.conf', localDir: directory, close,
      async seedFile(remote, path, seed = 'original') {
        await rc.call('operations/copyfile', copyRequest('gdrive:', SEEDS[seed].path, remoteFs(remote), path));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export function expectProcessExit(pid: number) {
  return expect.poll(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      return true;
    }
  }).toBe(true);
}
