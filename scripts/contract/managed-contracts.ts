import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { setConfigPassword } from '../../src/main/configPassword';
import { emptyIfPathMissing, NO_CLOBBER, REPLACE_EXISTING, remoteFs } from '../../src/main/rcloneClient';
import { configEncrypted } from '../../src/main/rcloneSupervisor';
import {
  BUCKET, MEMORY_FS, MEMORY_REMOTE, PINNED_VERSION, SEEDS, copyRequest,
  createConfig, expectProcessExit, startRealTarget, type ContractTarget,
} from './harness';
import { entryRef, moveActions, movesFor } from './file-contracts';

export function registerManagedContracts(target: () => ContractTarget, fixtureTimeoutMs: number) {
  it('operations/list reports a missing directory', async () => {
    const { rc, localDir } = target();
    const list = rc.call('operations/list', { fs: localDir, remote: 'missing' });
    await expect(list).rejects.toMatchObject({ status: 404, message: 'The directory was not found. Check the remote path.' });
    await expect(list.catch(emptyIfPathMissing)).resolves.toEqual([]);
  });

  it('operations/list accepts a structured Fs object', async () => {
    const { rc, localDir } = target();
    const remote = 'contract-local';
    await createConfig(rc, remote, 'local');
    const expected = await rc.call('operations/list', { fs: remoteFs(remote, localDir), remote: '' });
    expect(expected.list).toContainEqual(expect.objectContaining({ Path: SEEDS.original.path }));
    await expect(rc.call('operations/list', { fs: { _name: remote, _root: localDir }, remote: '' })).resolves.toEqual(expected);
  });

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
    const { moveFile } = await moveActions(active);
    await expect(moveFile(entryRef(remote, source), destination)).resolves.toBeUndefined();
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
    await movesFor(daemon).moveFile(entryRef(MEMORY_REMOTE, source), destination);
    await expect(rc.stat(MEMORY_REMOTE, destination)).resolves.toMatchObject({ size: SEEDS.original.bytes });
    await expect(rc.stat(MEMORY_REMOTE, occupied)).resolves.toMatchObject({ size: SEEDS.replacement.bytes });
  }, fixtureTimeoutMs);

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
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (...args) => {
      await preflight(...args);
      await seed(destination, SEEDS.replacement);
      await seed(`reference/${destination}`);
    });
    await expect.soft(movesFor(daemon).moveFile(entryRef(MEMORY_REMOTE, source), destination))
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
    const { moveFile } = await moveActions(active);
    const preflight = rc.requireMissingDestination.bind(rc);
    vi.spyOn(rc, 'requireMissingDestination').mockImplementationOnce(async (...args) => {
      await preflight(...args);
      await seedFile(MEMORY_REMOTE, child, 'replacement');
    });
    await expect.soft(moveFile(entryRef(MEMORY_REMOTE, source), destination))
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

  it('configId distinguishes configs with the same remote and sessionId changes on restart', async () => {
    const { daemon, rc } = target();
    if (!daemon) throw new Error('Expected a managed daemon.');
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    const { configId, sessionId } = daemon.current().daemon;
    expect(configId).toMatch(/^managed:/);
    expect(sessionId).toMatch(/\S/);

    await daemon.restart();
    await expect(daemon.client().call('config/get', { name: MEMORY_REMOTE })).resolves.toEqual({ type: 'memory' });
    expect(daemon.current().daemon).toMatchObject({ configId, sessionId: expect.stringMatching(/\S/) });
    expect(daemon.current().daemon.sessionId).not.toBe(sessionId);

    const other = await startRealTarget();
    try {
      await createConfig(other.rc, MEMORY_REMOTE, 'memory');
      await expect(other.rc.call('config/get', { name: MEMORY_REMOTE })).resolves.toEqual({ type: 'memory' });
      const otherConfigId = other.daemon?.current().daemon.configId;
      expect(otherConfigId).toMatch(/^managed:/);
      expect(otherConfigId).not.toBe(configId);
    } finally {
      await other.close();
    }
  }, fixtureTimeoutMs);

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
  }, fixtureTimeoutMs);
}
