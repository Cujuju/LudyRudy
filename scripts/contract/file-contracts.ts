import { expect, it, vi } from 'vitest';
import { parentRemotePath } from '../../src/shared/remotePath';
import { openDirectories } from '../../src/main/directories';
import { fileMoves } from '../../src/main/fileMoves';
import { NO_CLOBBER, remoteFs, type RcloneClient } from '../../src/main/rcloneClient';
import { type RcloneSupervisor } from '../../src/main/rcloneSupervisor';
import {
  BUCKET, CRYPT_REMOTE, MEMORY_FS, MEMORY_REMOTE, SEEDS, copyRequest,
  createConfig, createCrypt, type ContractTarget,
} from './harness';

export const movesFor = (daemon: RcloneSupervisor) => fileMoves(daemon, openDirectories(daemon));
export const entryRef = (remote: string, path: string) => ({
  parent: { remote, path: parentRemotePath(path) }, name: path.split('/').at(-1)!,
});

export async function moveActions({ rc, daemon }: ContractTarget) {
  if (daemon) {
    await daemon.refreshInventory();
    return movesFor(daemon);
  }
  const { remotes, configs } = await rc.remoteInventory(process.platform === 'win32');
  return movesFor({
    current: () => ({ daemon: { hostPlatform: process.platform, state: 'running' }, remotes }),
    forRemote: () => rc, isCurrentClient: (client: RcloneClient) => client === rc, remoteInventoryEpoch: () => 0,
    remoteConfigIdentity: (name: string) => configs.get(name),
  } as unknown as RcloneSupervisor);
}

export function registerFileContracts(target: () => ContractTarget) {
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
    await (await moveActions(active)).moveFile(entryRef(MEMORY_REMOTE, copy), moved);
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
    await expect.soft(rc.requireMissingDestination({ fs: MEMORY_FS, remote: destination })).rejects.toThrow('The destination already exists.');
    await expect.soft(rc.stat(MEMORY_REMOTE, source)).resolves.toMatchObject({ size: SEEDS.original.bytes, isDir: false });
    await expect.soft(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ isDir: true });
  });

  it('operations/fsinfo returns backend features through the move client', async () => {
    const { rc } = target();
    const { Name, Root, Features } = await rc.call('operations/fsinfo', { fs: MEMORY_FS });
    expect(Name).toBe(MEMORY_REMOTE);
    expect(Features).toMatchObject({ CaseInsensitive: false });
    await expect(rc.fsFeatures(MEMORY_REMOTE)).resolves.toEqual({
      caseInsensitive: false, bucketBased: Features?.BucketBased ?? false,
      bucketBasedRootOk: Features?.BucketBasedRootOK ?? false, root: Root ?? '',
    });
  });

  it.each(['file', 'directory'] as const)('preserves a %s collision introduced after move preflight', async (kind) => {
    const active = target();
    const { rc, seedFile } = active;
    const moves = await moveActions(active);
    const directory = kind === 'directory';
    const source = `${BUCKET}/source`;
    const destination = `${BUCKET}/destination`;
    const suffix = directory ? '/nested/report.txt' : '.txt';
    await seedFile(MEMORY_REMOTE, source + suffix);
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (...args) => {
      await preflight(...args);
      await seedFile(MEMORY_REMOTE, destination + suffix, 'replacement');
    });
    const move = directory ? moves.moveDirectory(entryRef(MEMORY_REMOTE, source), destination)
      : moves.moveFile(entryRef(MEMORY_REMOTE, source + suffix), destination + suffix);
    await expect.soft(move).rejects.toThrow(directory
      ? /(?:The destination already exists\.|The destination contains paths that are still present in the source folder\.) No files were moved\./
      : 'The destination already exists.');
    await expect.soft(rc.stat(MEMORY_REMOTE, source + suffix)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, destination + suffix)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  });

  it('exposes a directory merge when an unrelated entry appears after preflight', async () => {
    const active = target();
    const { rc, seedFile } = active;
    const { moveDirectory } = await moveActions(active);
    await seedFile(MEMORY_REMOTE, `${BUCKET}/source/nested/report.txt`);
    const destination = `${BUCKET}/destination`;
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (...args) => {
      await preflight(...args);
      await seedFile(MEMORY_REMOTE, `${destination}/keep.txt`, 'replacement');
    });
    await expect(moveDirectory(entryRef(MEMORY_REMOTE, `${BUCKET}/source`), destination))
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
    const { moveFile, moveDirectory } = await moveActions(active);
    await expect(moveFile(entryRef(remote, 'Docs/Report.txt'), 'docs/report.txt'))
      .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
    await expect(moveDirectory(entryRef(remote, 'Docs'), 'docs'))
      .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
    await expect(moveDirectory(entryRef(remote, 'Docs'), 'docs/sub'))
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
