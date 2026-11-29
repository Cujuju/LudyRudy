import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigPassword } from '../../src/main/configPassword';
import { moveDirectory, moveFile } from '../../src/main/fileMoves';
import { NO_CLOBBER, REPLACE_EXISTING, remoteFs } from '../../src/main/rcloneClient';
import { configEncrypted, type RcloneSupervisor } from '../../src/main/rcloneSupervisor';
import {
  BUCKET, CRYPT_REMOTE, MEMORY_FS, MEMORY_REMOTE, PINNED_VERSION, SEEDS, WRITE_OPTIONS,
  copyRequest, createConfig, createCrypt, electronFixture, expectProcessExit, hasPinnedBinary, remoteService,
  startFakeTarget, startRealTarget, type ContractTarget,
} from './harness';
import { registerJobContracts } from './job-contracts';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => electronFixture.profile },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'contract-test',
    encryptStringAsync: (value: string) => electronFixture.encrypt(value),
    decryptStringAsync: (value: Buffer) => electronFixture.decrypt(value),
  },
}));

const FIXTURE_TIMEOUT_MS = 20_000;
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

async function moveDaemon({ rc, daemon }: ContractTarget): Promise<RcloneSupervisor> {
  if (daemon) {
    await daemon.refreshInventory();
    return daemon;
  }
  return { current: () => ({ daemon: { hostPlatform: process.platform } }), forRemote: () => rc } as unknown as RcloneSupervisor;
}

function coreContracts(target: () => ContractTarget) {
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

function configContracts(target: () => ContractTarget) {
  const drive = { name: 'contract-offline-drive', type: 'drive', parameters: { scope: 'drive.readonly' } };

  it('config/providers exposes memory and the crypt password schema', async () => {
    const providers = await remoteService(target().rc).listProviders();
    expect(providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'memory', prefix: 'memory', isCrypt: false }),
      expect.objectContaining({ name: 'crypt', isCrypt: true, options: expect.arrayContaining([
        expect.objectContaining({ name: 'password', input: 'password', sensitive: true }),
      ]) }),
    ]));
  });

  it('config/create, update, get, dump, listremotes, and delete agree on persisted values', async () => {
    const { rc } = target();
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    const password = randomUUID();
    await expect(createCrypt(rc, password)).resolves.toEqual({ state: 'complete' });
    const parameters = { directory_name_encryption: false };
    await rc.call('config/update', { name: CRYPT_REMOTE, parameters, opt: WRITE_OPTIONS });
    const saved = await rc.call('config/get', { name: CRYPT_REMOTE });
    expect(saved).toMatchObject({
      type: 'crypt', remote: remoteFs(MEMORY_REMOTE, BUCKET), filename_encryption: 'standard', directory_name_encryption: 'false',
      password: expect.stringMatching(/\S/),
    });
    expect(saved.password).not.toBe(password);
    await expect(rc.call('config/dump')).resolves.toMatchObject({ [MEMORY_REMOTE]: { type: 'memory' }, [CRYPT_REMOTE]: saved });
    expect((await rc.call('config/listremotes')).remotes).toEqual(expect.arrayContaining([MEMORY_REMOTE, CRYPT_REMOTE]));
    await rc.call('config/delete', { name: CRYPT_REMOTE });
    await rc.call('config/delete', { name: MEMORY_REMOTE });
    const { remotes } = await rc.call('config/listremotes');
    const dump = await rc.call('config/dump');
    for (const name of [MEMORY_REMOTE, CRYPT_REMOTE]) {
      expect(remotes ?? []).not.toContain(name);
      expect(dump).not.toHaveProperty(name);
    }
  });

  it('remoteInventory redacts passwords but fingerprints changes to them', async () => {
    const { rc } = target();
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await createCrypt(rc);
    const windows = process.platform === 'win32';
    const before = await rc.remoteInventory(windows);
    expect(before.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(before.remotes.find(({ name }) => name === CRYPT_REMOTE)).toEqual({
      name: CRYPT_REMOTE, type: 'crypt', isCrypt: true, targetRemote: MEMORY_REMOTE, targetPath: BUCKET,
      filenameEncryption: 'standard', directoryNameEncryption: true,
      config: { type: 'crypt', remote: remoteFs(MEMORY_REMOTE, BUCKET), filename_encryption: 'standard', directory_name_encryption: 'true' },
    });
    await expect(rc.remoteInventory(windows)).resolves.toEqual(before);
    await rc.call('config/update', { name: CRYPT_REMOTE, parameters: { password: randomUUID() }, opt: WRITE_OPTIONS });
    const after = await rc.remoteInventory(windows);
    expect(after.remotes).toEqual(before.remotes);
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it.each(['create', 'update'] as const)('remoteService resumes %s configuration prompts without cloud OAuth', async (action) => {
    const { rc } = target();
    const { name, type } = drive;
    const token = JSON.stringify({ access_token: randomUUID() });
    const service = remoteService(rc);
    if (action === 'update') await createConfig(rc, name, type, { token });
    let result = action === 'create'
      ? await service.createRemote({ ...drive, parameters: { ...drive.parameters, token } })
      : await service.updateRemote(drive);
    for (const [question, answer] of [['shared-client', true], ['refresh-token', false], ['shared-drive', false]] as const) {
      expect(result).toMatchObject({ state: 'pending', question, id: expect.stringMatching(/\S/) });
      if (result.state !== 'pending') throw new Error(`Missing ${question} continuation.`);
      await expect(service.remoteEditor(drive)).resolves.toMatchObject({ configuration: result });
      const { id } = result;
      result = await service.continueRemoteConfig(id, answer);
      await expect(service.continueRemoteConfig(id, answer)).resolves.toMatchObject({ state: 'incomplete', message: expect.stringContaining('expired') });
    }
    expect(result).toEqual({ state: 'complete' });
    await expect(rc.call('config/get', { name })).resolves.toMatchObject({ type, token, ...drive.parameters });
    expect(await service.remoteEditor(drive)).not.toHaveProperty('configuration');
  });

  it('Drive with custom OAuth credentials starts at token refresh on create and update', async () => {
    const { rc } = target();
    const { name, type } = drive;
    const parameters = { ...drive.parameters, client_id: randomUUID(), client_secret: randomUUID(), token: JSON.stringify({ access_token: randomUUID() }) };
    const prompt = { State: '*oauth-confirm,teamdrive,oauth,', Option: { Name: 'config_refresh_token', Type: 'bool' } };
    await expect(createConfig(rc, name, type, parameters)).resolves.toMatchObject(prompt);
    await expect(rc.call('config/update', { name, parameters: drive.parameters, opt: WRITE_OPTIONS })).resolves.toMatchObject(prompt);
  });

  it('config/update stops at an unsupported continuation without changing the saved remote', async () => {
    const { rc } = target();
    const { name, type } = drive;
    await createConfig(rc, name, type);
    const service = remoteService(rc);
    const step = await service.updateRemote(drive);
    expect(step).toMatchObject({ state: 'pending', question: 'shared-client' });
    if (step.state !== 'pending') throw new Error('Missing shared client continuation.');
    const saved = await rc.call('config/get', { name });
    expect(saved).toEqual({ type, ...drive.parameters });
    await expect(service.continueRemoteConfig(step.id, true)).resolves.toMatchObject({
      state: 'incomplete', message: expect.stringContaining('cannot display'),
    });
    await expect(rc.call('config/get', { name })).resolves.toEqual(saved);
    await expect(service.remoteEditor(drive)).resolves.not.toHaveProperty('configuration');
  });
}

function fileContracts(target: () => ContractTarget) {
  it('operations/mkdir and operations/stat distinguish existing and missing paths', async () => {
    const { rc } = target();
    await expect(rc.stat(MEMORY_REMOTE, BUCKET)).resolves.toBeNull();
    await rc.call('operations/mkdir', { fs: MEMORY_FS, remote: BUCKET });
    await expect(rc.stat(MEMORY_REMOTE, BUCKET)).resolves.toMatchObject({ name: BUCKET, path: BUCKET, isDir: true });
    await expect(rc.list(MEMORY_REMOTE, BUCKET)).resolves.toEqual([]);
  });

  it('operations/list preserves literal filenames and remote-root-relative paths', async () => {
    const { rc, seedFile } = target();
    const names = ['café [literal] #100%.txt', ...(process.platform === 'win32' ? [] : ['colon:back\\slash?.txt'])];
    for (const name of names) await seedFile(MEMORY_REMOTE, `${BUCKET}/${name}`);
    const { list } = await rc.call('operations/list', { fs: MEMORY_FS, remote: BUCKET });
    expect(list).toHaveLength(names.length);
    for (const name of names) {
      const path = `${BUCKET}/${name}`;
      expect.soft(list).toContainEqual(expect.objectContaining({ Name: name, Path: path, IsDir: false }));
      await expect(rc.stat(MEMORY_REMOTE, path)).resolves.toMatchObject({ name, isDir: false });
    }
    expect(await rc.list(MEMORY_REMOTE, BUCKET)).toEqual(expect.arrayContaining(names.map((name) =>
      expect.objectContaining({ name, path: `${BUCKET}/${name}`, isDir: false }))));
  });

  it('memory root aliases with and without a trailing slash share the same entries', async () => {
    const { rc, seedFile } = target();
    const slashRoot = remoteFs(MEMORY_REMOTE, '/');
    const seed = `${BUCKET}/seed.txt`;
    const copy = `${BUCKET}/via-slash.txt`;
    await seedFile(MEMORY_REMOTE, seed);
    await expect(rc.call('operations/list', { fs: slashRoot, remote: '' })).resolves.toMatchObject({
      list: [expect.objectContaining({ Name: BUCKET, IsDir: true })],
    });
    await rc.call('operations/copyfile', copyRequest(MEMORY_FS, seed, slashRoot, copy));
    await expect(rc.stat(MEMORY_REMOTE, copy)).resolves.toMatchObject({ name: 'via-slash.txt', isDir: false, size: SEEDS.original.bytes });
  });

  it.each(['crypt', 'backing'] as const)('crypt shows backing names and deleting through the %s view removes both entries', async (view) => {
    const { rc, seedFile } = target();
    await createCrypt(rc);
    const name = 'private-note.txt';
    await seedFile(CRYPT_REMOTE, name);
    const [plain] = await rc.list(CRYPT_REMOTE, '');
    const [shown] = await rc.list(CRYPT_REMOTE, '', true);
    expect(plain).toMatchObject({ name, path: name, isDir: false });
    expect(plain).not.toHaveProperty('encrypted');
    expect(shown).toMatchObject({ name, path: name, encrypted: expect.stringMatching(/\S/) });
    expect(shown?.encrypted).not.toBe(name);
    const backing = await rc.list(MEMORY_REMOTE, BUCKET);
    expect(backing.map(({ name }) => name)).toEqual([shown?.encrypted]);
    if (!shown?.encrypted) throw new Error('Missing encrypted filename.');
    const request = view === 'crypt'
      ? { fs: remoteFs(CRYPT_REMOTE), remote: name }
      : { fs: remoteFs(MEMORY_REMOTE, BUCKET), remote: shown.encrypted };
    await rc.call('operations/deletefile', request);
    await expect(rc.stat(CRYPT_REMOTE, name)).resolves.toBeNull();
    await expect(rc.list(CRYPT_REMOTE, '')).resolves.toEqual([]);
    await expect(rc.list(MEMORY_REMOTE, BUCKET)).resolves.toEqual([]);
  });

  it('operations/copyfile, movefile, deletefile, and purge mutate the requested paths', async () => {
    const active = target();
    const { rc, seedFile } = active;
    const source = `${BUCKET}/source.txt`;
    const copy = `${BUCKET}/copy.txt`;
    const moved = `${BUCKET}/moved.txt`;
    await seedFile(MEMORY_REMOTE, source);
    const entry = { size: SEEDS.original.bytes, isDir: false };
    await rc.call('operations/copyfile', copyRequest(MEMORY_FS, source, MEMORY_FS, copy));
    await expect(rc.stat(MEMORY_REMOTE, source)).resolves.toMatchObject(entry);
    await expect(rc.stat(MEMORY_REMOTE, copy)).resolves.toMatchObject(entry);
    await moveFile(await moveDaemon(active), MEMORY_REMOTE, copy, MEMORY_REMOTE, moved);
    await expect(rc.stat(MEMORY_REMOTE, copy)).resolves.toBeNull();
    await expect(rc.stat(MEMORY_REMOTE, moved)).resolves.toMatchObject(entry);
    await rc.call('operations/deletefile', { fs: MEMORY_FS, remote: moved });
    await expect(rc.stat(MEMORY_REMOTE, moved)).resolves.toBeNull();
    await rc.call('operations/purge', { fs: MEMORY_FS, remote: BUCKET });
    await expect(rc.stat(MEMORY_REMOTE, source)).resolves.toBeNull();
    await expect(rc.stat(MEMORY_REMOTE, BUCKET)).resolves.toBeNull();
  });

  it.each(['original', 'replacement'] as const)('operations/movefile with NO_CLOBBER preserves an occupied %s destination', async (seed) => {
    const { rc, seedFile } = target();
    const source = `${BUCKET}/source.txt`;
    const destination = `${BUCKET}/occupied.txt`;
    await seedFile(MEMORY_REMOTE, source);
    await seedFile(MEMORY_REMOTE, destination, seed);
    const request = { ...copyRequest(MEMORY_FS, source, MEMORY_FS, destination), _config: NO_CLOBBER };
    await expect.soft(rc.call('operations/movefile', request)).rejects.toMatchObject({ message: 'The destination already exists.' });
    await expect.soft(rc.stat(MEMORY_REMOTE, source)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect.soft(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ size: SEEDS[seed].bytes });
  });

  it('the move preflight rejects an occupied memory-backend directory', async () => {
    const { rc, seedFile } = target();
    const source = `${BUCKET}/source.txt`;
    const destination = `${BUCKET}/occupied`;
    await seedFile(MEMORY_REMOTE, source);
    await seedFile(MEMORY_REMOTE, `${destination}/keep.txt`, 'replacement');
    await expect.soft(rc.requireMissingDestination(MEMORY_REMOTE, destination)).rejects.toThrow('The destination already exists.');
    await expect.soft(rc.stat(MEMORY_REMOTE, source)).resolves.toMatchObject({ size: SEEDS.original.bytes, isDir: false });
    await expect.soft(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ isDir: true });
  });

  it('operations/fsinfo returns backend features through the move client', async () => {
    const { rc } = target();
    const { Features } = await rc.call('operations/fsinfo', { fs: MEMORY_FS });
    expect(Features).toMatchObject({ CaseInsensitive: false });
    await expect(rc.fsFeatures(MEMORY_REMOTE)).resolves.toEqual({ caseInsensitive: false });
  });

  it.each(['file', 'directory'] as const)('preserves a %s collision introduced after move preflight', async (kind) => {
    const active = target();
    const { rc, seedFile } = active;
    const daemon = await moveDaemon(active);
    const directory = kind === 'directory';
    const source = `${BUCKET}/source`;
    const destination = `${BUCKET}/destination`;
    const suffix = directory ? '/nested/report.txt' : '.txt';
    await seedFile(MEMORY_REMOTE, source + suffix);
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (remote, path) => {
      await preflight(remote, path);
      await seedFile(MEMORY_REMOTE, destination + suffix, 'replacement');
    });
    const move = directory ? moveDirectory(daemon, MEMORY_REMOTE, source, destination)
      : moveFile(daemon, MEMORY_REMOTE, source + suffix, MEMORY_REMOTE, destination + suffix);
    await expect.soft(move).rejects.toThrow(directory
      ? /(?:The destination already exists\.|The destination contains paths that are still present in the source folder\.) No files were moved\./
      : 'The destination already exists.');
    await expect.soft(rc.stat(MEMORY_REMOTE, source + suffix)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, destination + suffix)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  });

  it('exposes a directory merge when an unrelated entry appears after preflight', async () => {
    const active = target();
    const { rc, seedFile } = active;
    const daemon = await moveDaemon(active);
    await seedFile(MEMORY_REMOTE, `${BUCKET}/source/nested/report.txt`);
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (remote, path) => {
      await preflight(remote, path);
      await seedFile(remote, `${path}/keep.txt`, 'replacement');
    });
    const destination = `${BUCKET}/destination`;
    await expect(moveDirectory(daemon, MEMORY_REMOTE, `${BUCKET}/source`, destination))
      .rejects.toThrow('The destination contains entries that were not in the source folder when the move started. Check both folders.');
    await expect(rc.stat(MEMORY_REMOTE, `${destination}/nested/report.txt`)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, `${destination}/keep.txt`)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  });

  it('rejects case aliases and directory overlap on a case-insensitive backend', async (context) => {
    const active = target();
    const { rc, seedFile, localDir } = active;
    const remote = 'contract-local';
    await createConfig(rc, remote, 'local');
    if (!(await rc.fsFeatures(remote)).caseInsensitive) return context.skip();
    const fs = remoteFs(remote, localDir);
    await seedFile(MEMORY_REMOTE, 'Report.txt');
    await rc.call('operations/copyfile', copyRequest(MEMORY_FS, 'Report.txt', fs, 'Docs/Report.txt'));
    await expect(rc.call('operations/stat', { fs, remote: 'docs/report.txt' })).resolves.toMatchObject({ item: { IsDir: false } });
    const daemon = await moveDaemon(active);
    await expect(moveFile(daemon, remote, 'Docs/Report.txt', remote, 'docs/report.txt'))
      .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
    await expect(moveDirectory(daemon, remote, 'Docs', 'docs'))
      .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
    await expect(moveDirectory(daemon, remote, 'Docs', 'docs/sub'))
      .rejects.toThrow('Choose a destination outside the source tree.');
  });

  it('operations/movefile with NO_CLOBBER preserves an occupied local directory and its contents', async () => {
    const { rc, seedFile, localDir } = target();
    const localRemote = 'contract-local';
    const fs = remoteFs(localRemote, localDir);
    const source = `${BUCKET}/source.txt`;
    const destination = 'occupied';
    const filename = 'keep.txt';
    const child = `${destination}/${filename}`;
    await createConfig(rc, localRemote, 'local');
    await seedFile(MEMORY_REMOTE, source);
    await seedFile(MEMORY_REMOTE, child, 'replacement');
    await rc.call('operations/copyfile', copyRequest(MEMORY_FS, child, fs, child));

    const request = { ...copyRequest(MEMORY_FS, source, fs, destination), _config: NO_CLOBBER };
    await expect.soft(rc.call('operations/movefile', request)).rejects.toMatchObject({ status: 500, message: 'The destination already exists.' });
    await expect.soft(rc.stat(MEMORY_REMOTE, source)).resolves.toMatchObject({ size: SEEDS.original.bytes, isDir: false });
    await expect.soft(rc.call('operations/stat', { fs, remote: destination })).resolves.toMatchObject({ item: { IsDir: true } });
    await expect(rc.call('operations/list', { fs, remote: destination })).resolves.toMatchObject({
      list: [expect.objectContaining({ Name: filename, Size: SEEDS.replacement.bytes, IsDir: false })],
    });
  });

  it('operations/about returns local quota and rejects unsupported memory quota', async () => {
    const { rc, localDir } = target();
    const quota = await rc.call('operations/about', { fs: localDir });
    expect(quota.total).toBeGreaterThan(0);
    expect(quota.used).toBeGreaterThanOrEqual(0);
    expect(quota.free).toBeGreaterThanOrEqual(0);
    await expect(rc.quota(MEMORY_REMOTE)).rejects.toMatchObject({ status: 500 });
  });
}

function managedContracts(target: () => ContractTarget) {
  it('operations/copyfile only replaces an occupied file with explicit replacement', async () => {
    const { rc, localDir } = target();
    const destination = 'occupied.txt';
    const destinationPath = join(localDir, destination);
    const original = await readFile(join(localDir, SEEDS.original.path));
    const replacement = await readFile(join(localDir, SEEDS.replacement.path));
    await rc.call('operations/copyfile', copyRequest(localDir, SEEDS.original.path, localDir, destination));
    const request = copyRequest(localDir, SEEDS.replacement.path, localDir, destination);

    await expect(rc.call('operations/copyfile', { ...request, _config: NO_CLOBBER }))
      .rejects.toMatchObject({ message: 'The destination already exists.' });
    expect((await readFile(destinationPath)).equals(original)).toBe(true);
    await rc.call('operations/copyfile', { ...request, _config: REPLACE_EXISTING });
    expect((await readFile(destinationPath)).equals(replacement)).toBe(true);
  });

  it('moves a local file to a free name', async () => {
    const active = target();
    const { rc, localDir } = active;
    const remote = 'contract-local';
    await createConfig(rc, remote, 'alias', { remote: localDir });
    const { path: source, bytes } = SEEDS.original;
    const destination = 'renamed.pdf';
    await expect(moveFile(await moveDaemon(active), remote, source, remote, destination)).resolves.toBeUndefined();
    await expect(rc.stat(remote, source)).resolves.toBeNull();
    await expect(rc.stat(remote, destination)).resolves.toMatchObject({ size: bytes, isDir: false });
  });

  it('moves to the requested name with inherited --name-transform', async () => {
    const { daemon, localDir } = target();
    if (!daemon) throw new Error('Expected a managed daemon.');
    vi.stubEnv('RCLONE_NAME_TRANSFORM', 'replace=destination:occupied');
    await daemon.restart();
    const rc = daemon.client();
    const source = `${BUCKET}/source.txt`;
    const destination = `${BUCKET}/destination.txt`;
    const occupied = `${BUCKET}/occupied.txt`;
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await rc.call('operations/copyfile', copyRequest(localDir, SEEDS.original.path, MEMORY_FS, source));
    await rc.call('operations/copyfile', copyRequest(localDir, SEEDS.replacement.path, MEMORY_FS, occupied));
    await daemon.refreshInventory();
    await moveFile(daemon, MEMORY_REMOTE, source, MEMORY_REMOTE, destination);
    await expect(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, occupied)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  }, FIXTURE_TIMEOUT_MS);

  it('rejects a late file collision with inherited --compare-dest', async () => {
    const { daemon } = target();
    if (!daemon) throw new Error('Expected a managed daemon.');
    vi.stubEnv('RCLONE_COMPARE_DEST', remoteFs(MEMORY_REMOTE, 'reference'));
    await daemon.restart();
    const rc = daemon.client();
    const source = `${BUCKET}/source.txt`;
    const destination = `${BUCKET}/destination.txt`;
    const seed = (path: string, fixture = SEEDS.original) =>
      rc.call('operations/copyfile', copyRequest(target().localDir, fixture.path, MEMORY_FS, path));
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await seed(source);
    await daemon.refreshInventory();
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (remote, path) => {
      await preflight(remote, path);
      await seed(destination, SEEDS.replacement);
      await seed(`reference/${destination}`);
    });
    await expect.soft(moveFile(daemon, MEMORY_REMOTE, source, MEMORY_REMOTE, destination))
      .rejects.toThrow('The destination already exists.');
    await expect.soft(rc.stat(MEMORY_REMOTE, source)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  });

  it('reports a late memory prefix collision alongside the moved file', async () => {
    const active = target();
    const { rc, seedFile } = active;
    const source = `${BUCKET}/source.txt`;
    const destination = `${BUCKET}/destination`;
    const child = `${destination}/keep.txt`;
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await seedFile(MEMORY_REMOTE, source);
    const daemon = await moveDaemon(active);
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (remote, path) => {
      await preflight(remote, path);
      await seedFile(remote, child, 'replacement');
    });
    await expect.soft(moveFile(daemon, MEMORY_REMOTE, source, MEMORY_REMOTE, destination))
      .rejects.toThrow('both the moved file and folder now exist at the destination');
    await expect.soft(rc.stat(MEMORY_REMOTE, source)).resolves.toBeNull();
    await expect.soft(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ isDir: false, size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, child)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  });

  it('fscache/clear succeeds on the managed daemon', async () => {
    await expect(target().rc.call('fscache/clear')).resolves.toEqual({});
  });

  it('openDaemon starts the pinned binary with disposable paths and stops it through core/quit', async () => {
    const { rc, daemon, cacheDir, configPath } = target();
    if (!daemon) throw new Error('Expected a managed daemon.');
    const { pid } = await rc.call('core/pid');
    expect(daemon.current().daemon).toMatchObject({ pid, state: 'running', mode: 'managed', version: PINNED_VERSION, configPath, configEncrypted: false });
    await expect(rc.call('config/paths')).resolves.toMatchObject({ config: configPath, cache: cacheDir });
    const call = vi.spyOn(rc, 'call');
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');
    try {
      await daemon.stop();
      expect(call).toHaveBeenCalledWith('core/quit');
      await expectProcessExit(pid);
      const fallbackSignals = kill.mock.calls.flatMap(([signal], index) => {
        const child = kill.mock.contexts[index];
        return child instanceof ChildProcess && child.pid === pid ? [signal] : [];
      });
      expect(fallbackSignals, 'Signals sent to the managed daemon after core/quit').toEqual([]);
      expect(daemon.current().daemon).toMatchObject({ state: 'stopped', pid: null });
    } finally {
      call.mockRestore();
      kill.mockRestore();
    }
  });

  it('setConfigPassword encrypts via stdin and openDaemon restarts with RCLONE_CONFIG_PASS', async () => {
    const { daemon, configPath, rc } = target();
    if (!daemon) throw new Error('Expected a managed daemon.');
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await setConfigPassword(daemon, randomUUID());
    await expect(configEncrypted(configPath)).resolves.toBe(true);
    expect(await readFile(configPath, 'utf8')).not.toContain(`[${MEMORY_REMOTE}]`);
    expect(daemon.current().daemon).toMatchObject({ state: 'running', configEncrypted: true });
    expect(daemon.client()).not.toBe(rc);
    await expect(daemon.client().call('config/get', { name: MEMORY_REMOTE })).resolves.toEqual({ type: 'memory' });
  }, FIXTURE_TIMEOUT_MS);
}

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

    coreContracts(target);
    configContracts(target);
    describe('file operations and jobs', () => {
      beforeEach(async () => { await createConfig(target().rc, MEMORY_REMOTE, 'memory'); });
      fileContracts(target);
      registerJobContracts(target);
    });
    if (real) managedContracts(target);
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
