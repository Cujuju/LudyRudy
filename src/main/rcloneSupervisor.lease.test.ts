import { directory, FakeChild, fixture, mocks } from './rcloneSupervisorTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { linkSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { acquireConfigLease, resolveCanonicalConfigPath } from './configLock';
import { openDaemon } from './rcloneSupervisor';

describe('RcloneSupervisor', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('stops and starts again after %s on lock release', async (code) => {
    const first = new FakeChild();
    const second = new FakeChild();
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    fixture(() => first.close());
    const daemon = openDaemon();
    await daemon.start();
    const lockPath = `${daemon.current().daemon.configPath}.ludyrudy.lock`;
    const filesystemCall = code === 'EPERM' ? rmSync : readFileSync;
    vi.mocked(filesystemCall).mockImplementationOnce(() => {
      throw Object.assign(new Error('The lock file is held open.'), { code });
    });

    await expect(daemon.stop()).resolves.toBeUndefined();
    expect(first.kill).not.toHaveBeenCalled();
    expect(filesystemCall).toHaveBeenLastCalledWith(lockPath, code === 'EPERM' ? { force: true } : 'utf8');
    if (code !== 'EPERM') expect(rmSync).not.toHaveBeenCalledWith(lockPath, { force: true });
    await daemon.start();
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(daemon.current().daemon.state).toBe('running');
    fixture(() => second.close());
    await daemon.stop();
  });

  it.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')('contends for one lease across filesystem aliases', async () => {
    const aliasDirectory = await mkdtemp(join(tmpdir(), 'ludyrudy-config-alias-'));
    const name = 'long-rclone-config-file.conf';
    const configPath = join(aliasDirectory, name);
    try {
      await writeFile(configPath, '');
      const aliases: string[] = [];
      if (process.platform === 'win32') {
        const { execFileSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        const shortPath = execFileSync('cmd.exe', ['/d', '/u', '/c', `for %I in (${name}) do @echo %~sI`], {
          cwd: aliasDirectory, encoding: 'utf16le',
        }).trim();
        if (basename(shortPath).toLowerCase() !== name) aliases.push(shortPath);
      }
      const caseAlias = join(aliasDirectory, name.toUpperCase());
      if (statSync(caseAlias, { throwIfNoEntry: false })) aliases.push(caseAlias);

      const lease = await acquireConfigLease(configPath, 'daemon');
      for (const alias of aliases) {
        expect(resolveCanonicalConfigPath(alias)).toBe(lease.configPath);
        await expect(acquireConfigLease(alias, 'encryption')).rejects.toThrow('Another LudyRudy process');
      }
    } finally {
      await rm(aliasDirectory, { recursive: true, force: true });
    }
  });

  it('publishes a complete lease even with a crash-left temp file', async () => {
    const configPath = join(directory, 'rclone.conf');
    await writeFile(`${configPath}.ludyrudy.lock.${crypto.randomUUID()}.tmp`, '');
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(linkSync).mockImplementationOnce((temp, lockPath) => {
      expect(statSync(lockPath, { throwIfNoEntry: false })).toBeUndefined();
      fs.linkSync(temp, lockPath);
      expect(JSON.parse(readFileSync(lockPath, 'utf8'))).toMatchObject({
        token: expect.any(String), pid: process.pid, childPid: null, owner: 'daemon',
      });
    });
    (await acquireConfigLease(configPath, 'daemon')).release();
    expect(linkSync).toHaveBeenCalledOnce();
    expect(rmSync).toHaveBeenCalledWith(vi.mocked(linkSync).mock.calls[0]?.[0], { force: true });
  });

  it.each([
    'local owner', 'foreign machine', 'unknown machine', 'foreign PID namespace', 'foreign reclaim intent',
    ...(['linux', 'darwin', 'win32'].includes(process.platform) ? ['prior boot'] : []),
  ])('applies reclaim rules to a lease with a %s', async (entry) => {
    const configPath = join(directory, 'rclone.conf');
    const lockPath = `${configPath}.ludyrudy.lock`;
    await acquireConfigLease(configPath, 'daemon');
    const record = { ...JSON.parse(await readFile(lockPath, 'utf8')) as { machine: string; boot: string | null; pidNamespace: string }, pid: 999_999, childPid: process.pid };
    await writeFile(lockPath, JSON.stringify(record));
    await expect(acquireConfigLease(configPath, 'encryption')).rejects.toThrow('Another LudyRudy process');
    const foreign = '0000000000999999';
    const priorBoot = entry === 'prior boot';
    const machine = entry === 'foreign machine' ? foreign : entry === 'unknown machine' ? null : record.machine;
    const boot = priorBoot ? foreign : record.boot;
    const pidNamespace = entry === 'foreign PID namespace' || priorBoot ? foreign : record.pidNamespace;
    const pid = priorBoot ? process.pid : record.pid;
    await writeFile(lockPath, JSON.stringify({ ...record, machine, boot, pidNamespace, pid, childPid: priorBoot ? process.pid : null }));
    if (entry === 'foreign reclaim intent' || priorBoot) {
      await mkdir(`${lockPath}.reclaim`);
      await writeFile(join(`${lockPath}.reclaim`, `${priorBoot ? machine : foreign}-${boot ?? 'none'}-${pidNamespace}-${pid}-${crypto.randomUUID()}`), '');
    }
    if (entry !== 'local owner' && !priorBoot) return expect(acquireConfigLease(configPath, 'encryption')).rejects.toThrow('Another LudyRudy process');
    (await acquireConfigLease(configPath, 'encryption')).release();
    expect(statSync(`${lockPath}.reclaim`, { throwIfNoEntry: false })).toBeUndefined();
  });

  it('preserves the action conflict when a competing lease prevents restart', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture(() => child.close());
    const daemon = openDaemon();
    await daemon.start();
    const conflict = new Error('The rclone config changed during encryption setup. Try again.');
    await expect(daemon.whileStopped(async () => {
      await acquireConfigLease(join(directory, 'rclone.conf'), 'encryption');
      throw conflict;
    })).rejects.toBe(conflict);
    expect(daemon.current().daemon.error).toContain('Another LudyRudy process');
  });
});
