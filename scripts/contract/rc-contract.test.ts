import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { remoteFs } from '../../src/main/rcloneClient';
import {
  MEMORY_FS, MEMORY_REMOTE, SEEDS, copyRequest, createConfig, electronFixture,
  hasPinnedBinary, startFakeTarget, startRealTarget, type ContractTarget,
} from './harness';
import { registerConfigContracts } from './config-contracts';
import { registerCoreContracts } from './core-contracts';
import { registerFileContracts } from './file-contracts';
import { registerJobContracts } from './job-contracts';
import { registerManagedContracts } from './managed-contracts';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => electronFixture.profile },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'contract-test',
    encryptStringAsync: (value: string) => electronFixture.encrypt(value),
    decryptStringAsync: (value: Buffer) => electronFixture.decrypt(value),
  },
}));

const FIXTURE_TIMEOUT_MS = 20_000;
for (const [name, start] of [['real', startRealTarget], ['fake', startFakeTarget]] as const) {
  const real = name === 'real';
  describe.skipIf(real && !hasPinnedBinary && process.env.RCLONE_CONTRACT_REQUIRED !== '1')(name, () => {
    let active: ContractTarget | undefined;
    const target = () => {
      if (!active) throw new Error('RC target was not started.');
      return active;
    };
    beforeAll(() => {
      if (real && !hasPinnedBinary) throw new Error('RCLONE_CONTRACT_REQUIRED=1 but the pinned rclone is missing. Run pnpm rclone:fetch.');
    });
    beforeEach(async () => { active = await start(); }, FIXTURE_TIMEOUT_MS);
    afterEach(async () => { await active?.close(); active = undefined; }, FIXTURE_TIMEOUT_MS);

    registerCoreContracts(target);
    registerConfigContracts(target);
    describe('file operations and jobs', () => {
      beforeEach(async () => { await createConfig(target().rc, MEMORY_REMOTE, 'memory'); });
      registerFileContracts(target);
      registerJobContracts(target);
    });
    if (real) registerManagedContracts(target, FIXTURE_TIMEOUT_MS);
    else {
      it('copies POSIX absolute local paths from root and excludes relative paths', async () => {
        const { rc, seedFile } = target();
        const localRemote = 'contract-local';
        const fs = remoteFs(localRemote, '/tmp/demo/');
        await createConfig(rc, MEMORY_REMOTE, 'memory');
        await createConfig(rc, localRemote, 'local');
        await seedFile(MEMORY_REMOTE, 'occupied/keep.txt', 'replacement');
        await rc.call('operations/copyfile', copyRequest(MEMORY_FS, 'occupied/keep.txt', fs, 'occupied/keep.txt'));
        await expect(rc.call('operations/stat', { fs, remote: 'occupied' })).resolves.toMatchObject({ item: { IsDir: true } });
        await expect(rc.call('operations/list', { fs, remote: 'occupied' })).resolves.toMatchObject({
          list: [expect.objectContaining({ Name: 'keep.txt', Size: SEEDS.replacement.bytes, IsDir: false })],
        });

        const absoluteFromRoot = 'tmp/demo/absolute.txt';
        const relativePath = 'relative.txt';
        await seedFile(localRemote, `/${absoluteFromRoot}`);
        await seedFile(localRemote, relativePath);
        const root = { fs: remoteFs(localRemote, '/'), remote: '' };
        await expect(rc.call('operations/stat', root)).resolves.toMatchObject({ item: { IsDir: true } });
        await rc.call('operations/mkdir', root);
        await expect(rc.call('operations/list', root)).resolves.toMatchObject({
          list: [expect.objectContaining({ Name: 'tmp', IsDir: true })],
        });

        const { jobid } = await rc.call('sync/copy', {
          srcFs: root.fs, dstFs: MEMORY_FS, _async: true, _config: { DryRun: false }, _filter: { ExcludeRule: [] },
        });
        await expect.poll(() => rc.call('job/status', { jobid })).toMatchObject({ finished: true, success: true });
        await expect.soft(rc.stat(MEMORY_REMOTE, absoluteFromRoot)).resolves.toMatchObject({ isDir: false, size: SEEDS.original.bytes });
        await expect(rc.stat(MEMORY_REMOTE, relativePath)).resolves.toBeNull();
      });
    }
  });
}
