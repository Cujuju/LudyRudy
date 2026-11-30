import { beforeEach, describe, expect, it } from 'vitest';
import { remoteFs } from '../../src/main/rcloneClient';
import {
  BUCKET, MEMORY_FS, MEMORY_REMOTE, PINNED_VERSION, SEEDS, createConfig,
  type ContractTarget,
} from './harness';

const BYTES_PER_KIBIBYTE = 1024;
const BYTES_PER_MEBIBYTE = BYTES_PER_KIBIBYTE ** 2;
const BYTES_PER_GIBIBYTE = BYTES_PER_KIBIBYTE ** 3;
const RELEASE_MOUNTS: Partial<Record<string, string[]>> = {
  'win32-x64': ['cmount'],
  'linux-x64': ['mount', 'mount2', 'nfsmount'],
  'darwin-x64': ['cmount', 'mount2', 'nfsmount'],
  'darwin-arm64': ['cmount', 'nfsmount'],
};
const resetStats = { bytes: 0, totalBytes: 0, speed: 0, eta: null, transfers: 0, totalTransfers: 0, checks: 0, errors: 0 };

export function registerCoreContracts(target: () => ContractTarget) {
  it('core/version and core/pid identify the pinned daemon', async () => {
    const { rc } = target();
    const os = process.platform === 'win32' ? 'windows' : process.platform;
    await expect(rc.call('core/version')).resolves.toMatchObject({ version: PINNED_VERSION, os });
    const { pid } = await rc.call('core/pid');
    expect(pid).toBeGreaterThan(0);
    await expect(rc.call('core/pid')).resolves.toMatchObject({ pid });
  });

  it('config/paths reports config, cache, and temp locations', async () => {
    const { rc, configPath } = target();
    expect(await rc.call('config/paths')).toMatchObject({
      config: configPath, cache: expect.stringMatching(/\S/), temp: expect.stringMatching(/\S/),
    });
  });

  it('mount/types advertises the pinned release capabilities for the host', async () => {
    const mountTypes = await target().rc.mountTypes();
    const expected = RELEASE_MOUNTS[`${process.platform}-${process.arch}`];
    expect(mountTypes).not.toHaveLength(0);
    expect(new Set(mountTypes).size).toBe(mountTypes.length);
    if (expected) expect(mountTypes.toSorted()).toEqual(expected);
  });

  describe('with no active mounts', () => {
    beforeEach(async () => { await target().rc.call('mount/unmountall'); });

    it('vfs/list is empty', async () => {
      await expect(target().rc.call('vfs/list')).resolves.toEqual({ vfses: [] });
    });

    it.each(['vfs/stats', 'vfs/refresh', 'vfs/forget'] as const)('%s rejects an unmounted or unknown filesystem', async (method) => {
      const { rc } = target();
      await createConfig(rc, MEMORY_REMOTE, 'memory');
      for (const fs of [MEMORY_FS, remoteFs('missing-remote')]) {
        await expect.soft(rc.call(method, { fs })).rejects.toMatchObject({
          status: 500, message: 'The mount cache is no longer active.',
        });
      }
      await expect(rc.call(method)).rejects.toMatchObject({ status: 500 });
    });
  });

  it('core/bwlimit normalizes binary rates and restores unlimited rates', async () => {
    const { rc } = target();
    const rates = [
      ['128k', '128Ki', 128 * BYTES_PER_KIBIBYTE],
      ['128K', '128Ki', 128 * BYTES_PER_KIBIBYTE],
      ['128Ki', '128Ki', 128 * BYTES_PER_KIBIBYTE],
      ['1KiB', '1Ki', BYTES_PER_KIBIBYTE],
      ['1e3k', '1000Ki', 1_000 * BYTES_PER_KIBIBYTE],
      ['1_000k', '1000Ki', 1_000 * BYTES_PER_KIBIBYTE],
      ['0x1p1k', '2Ki', 2 * BYTES_PER_KIBIBYTE],
      ['1M', '1Mi', BYTES_PER_MEBIBYTE],
      ['1Mi', '1Mi', BYTES_PER_MEBIBYTE],
      ['1G', '1Gi', BYTES_PER_GIBIBYTE],
      ['1Gi', '1Gi', BYTES_PER_GIBIBYTE],
      ['1M:128k', '1Mi:128Ki', BYTES_PER_MEBIBYTE, 128 * BYTES_PER_KIBIBYTE],
      ['1M:1024k', '1Mi', BYTES_PER_MEBIBYTE],
      ['off', 'off', -1],
    ] as const;
    for (const [request, rate, tx, rx = tx] of rates) {
      const limit = { rate, bytesPerSecondTx: tx, bytesPerSecondRx: rx };
      await expect(rc.call('core/bwlimit', { rate: request })).resolves.toMatchObject(limit);
      await expect(rc.call('core/bwlimit')).resolves.toMatchObject(limit);
      await expect(rc.bandwidthLimit()).resolves.toMatchObject({ bwLimit: rate, bwLimitTx: tx, bwLimitRx: rx });
    }
  });

  it('core/bwlimit rejects an invalid rate and preserves the active limit', async () => {
    const { rc } = target();
    const limit = await rc.call('core/bwlimit', { rate: '128k' });
    for (const rate of ['garbage', '1KB', '1KIB']) {
      await expect.soft(rc.call('core/bwlimit', { rate })).rejects.toMatchObject({ status: 500 });
      await expect.soft(rc.call('core/bwlimit')).resolves.toEqual(limit);
    }
  });

  it('core/stats-reset clears accounting and core/transferred history', async () => {
    const { rc, seedFile } = target();
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await seedFile(MEMORY_REMOTE, `${BUCKET}/before-reset.txt`);
    await rc.call('core/stats-reset');
    await expect(rc.call('core/stats')).resolves.toMatchObject(resetStats);
    await expect(rc.transferred()).resolves.toEqual([]);
  });

  it('core/stats and core/transferred account for a completed file copy', async () => {
    const { rc, seedFile } = target();
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await rc.call('core/stats-reset');
    const name = 'accounted.txt';
    const bytes = SEEDS.original.bytes;
    await seedFile(MEMORY_REMOTE, `${BUCKET}/${name}`);
    expect.soft(await rc.stats()).toMatchObject({ bytes, transfers: 1, errors: 0 });
    expect.soft(await rc.transferred()).toEqual([
      expect.objectContaining({ name: SEEDS.original.path, size: bytes, bytes, checked: false, failed: false }),
    ]);
  });
}
