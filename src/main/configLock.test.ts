import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireConfigLease, createIdentityReader, type Identity } from './configLock';

const machineGuid = '12345678-abcd-4321-abcd-1234567890ab';
const machineOutput = `\r\n    MachineGuid    REG_SZ    ${machineGuid}  \r\n`;
const bootOutput = (value: string) => `\r\n    BootId    REG_DWORD    ${value}  \r\n`;
const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
const windowsIdentity: Identity = { machine: hash(machineGuid), boot: hash('26'), pidNamespace: hash('win32:host') };

afterEach(() => vi.restoreAllMocks());

it.each(['0x1A', '026'])('hashes MachineGuid and canonicalizes BootId %s', async (boot) => {
  const read = createIdentityReader({
    platform: 'win32',
    queryWindowsRegistry: async (value) => value === 'MachineGuid' ? machineOutput : bootOutput(boot),
  });
  await expect(read()).resolves.toEqual(windowsIdentity);
});

it('coalesces probes and retries an unresolved field on the next read', async () => {
  const timedOut = new AbortController();
  vi.spyOn(AbortSignal, 'timeout')
    .mockReturnValueOnce(new AbortController().signal)
    .mockReturnValueOnce(timedOut.signal);
  let bootAttempts = 0;
  const query = vi.fn(async (value: 'MachineGuid' | 'BootId') => {
    if (value === 'MachineGuid') return machineOutput;
    switch (++bootAttempts) {
      case 1: throw new Error('Registry query failed');
      case 2:
        queueMicrotask(() => timedOut.abort(new DOMException('Timed out', 'TimeoutError')));
        return new Promise<string>(() => {});
      case 3: return undefined;
      default: return bootOutput('0x1a');
    }
  });
  const read = createIdentityReader({ platform: 'win32', queryWindowsRegistry: query, delay: async () => {} });
  const controller = new AbortController();
  const cancelled = read(controller.signal);
  const reads = Promise.all([read(), read()]);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  const partial = { ...windowsIdentity, boot: null };
  await expect(reads).resolves.toEqual([partial, partial]);
  expect(query.mock.calls.map(([value]) => value)).toEqual(['MachineGuid', 'BootId', 'BootId', 'BootId']);
  await expect(read()).resolves.toEqual(windowsIdentity);
  await expect(read()).resolves.toEqual(windowsIdentity);
  expect(query.mock.calls.map(([value]) => value)).toEqual(['MachineGuid', 'BootId', 'BootId', 'BootId', 'BootId']);
});

describe('config lease boot identity', () => {
  const priorBoot = hash('25');
  const foreignMachine = hash('foreign machine');
  const stale = { ...windowsIdentity, token: 'stale-owner', owner: 'daemon', pid: process.pid, childPid: process.pid };
  let directory: string;
  let configPath: string;
  let lockPath: string;
  let reclaimPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ludyrudy-boot-lease-'));
    configPath = join(directory, 'rclone.conf');
    lockPath = `${configPath}.ludyrudy.lock`;
    reclaimPath = `${lockPath}.reclaim`;
  });
  afterEach(async () => rm(directory, { recursive: true, force: true }));

  it('refuses to publish a lease without machine or boot identity', async () => {
    for (const field of ['machine', 'boot'] as const) {
      const readIdentity = async () => ({ ...windowsIdentity, [field]: null });
      const error = await acquireConfigLease(configPath, 'daemon', { readIdentity }).catch((error: unknown) => error);
      await expect(readdir(directory)).resolves.toEqual([]);
      expect(error).toEqual(new Error('Could not verify the local machine and boot identity for the rclone config lock. Try again.'));
    }
  });

  function reusePid(liveness: string) {
    return vi.spyOn(process, 'kill').mockImplementation(() => {
      if (liveness === 'EPERM') throw Object.assign(new Error('Access denied'), { code: 'EPERM' });
      return true;
    });
  }

  async function writeClaim(machine: string | null) {
    await mkdir(reclaimPath);
    const marker = join(reclaimPath, `${machine}-${priorBoot}-${stale.pidNamespace}-${stale.pid}-stale-claim`);
    await writeFile(marker, '');
    return marker;
  }

  it.each(['live', 'EPERM'])('reclaims a prior-boot lease and marker after PID reuse (%s)', async (liveness) => {
    const kill = reusePid(liveness);
    await writeFile(lockPath, JSON.stringify({ ...stale, boot: priorBoot }));
    await writeClaim(stale.machine);
    const readIdentity = vi.fn(async () => windowsIdentity);
    const lease = await acquireConfigLease(configPath, 'encryption', { readIdentity });
    try {
      expect(JSON.parse(await readFile(lockPath, 'utf8'))).toMatchObject({ ...windowsIdentity, owner: 'encryption' });
      await expect(stat(reclaimPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(readIdentity).toHaveBeenCalledOnce();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      lease.release();
    }
  });

  it.each([
    ['same boot', windowsIdentity.boot, 'live'],
    ['same boot', windowsIdentity.boot, 'EPERM'],
    ['legacy boot', null, 'live'],
    ['legacy boot', null, 'EPERM'],
  ] as const)('preserves a %s lease with boot %s and PID status %s', async (_name, boot, liveness) => {
    const kill = reusePid(liveness);
    const original = JSON.stringify({ ...stale, boot });
    await writeFile(lockPath, original);
    await expect(acquireConfigLease(configPath, 'encryption', { readIdentity: async () => windowsIdentity }))
      .rejects.toThrow('Another LudyRudy process');
    expect(kill).toHaveBeenCalledWith(stale.pid, 0);
    expect(await readFile(lockPath, 'utf8')).toBe(original);
  });

  it.each(['machine', 'reclaim intent'])('preserves a prior-boot lease with a foreign %s', async (foreign) => {
    const original = JSON.stringify({ ...stale, boot: priorBoot, machine: foreign === 'machine' ? foreignMachine : stale.machine });
    await writeFile(lockPath, original);
    const marker = foreign === 'reclaim intent' ? await writeClaim(foreignMachine) : undefined;
    await expect(acquireConfigLease(configPath, 'encryption', { readIdentity: async () => windowsIdentity }))
      .rejects.toThrow('Another LudyRudy process');
    expect(await readFile(lockPath, 'utf8')).toBe(original);
    if (marker) await expect(readFile(marker, 'utf8')).resolves.toBe('');
  });
});
