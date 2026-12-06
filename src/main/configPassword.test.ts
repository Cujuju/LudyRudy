import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acquireConfigLease, resolveCanonicalConfigPath } from './configLock';
import { setConfigPassword } from './configPassword';
import { CONFIG_CONFLICT_ERROR, digest, InterruptedConfigPasswordError, readConfigPassword, saveConfigPassword } from './settingsStore';
import type { RcloneSupervisor } from './rcloneSupervisor';

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  configPath: vi.fn<() => string>(),
  encrypt: vi.fn(async (value: string) => Buffer.from(value)),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const { execFile } = await importOriginal<typeof import('node:child_process')>();
  return {
    execFile: (file: string, args: string[], options: import('node:child_process').ExecFileOptions, done: (error: Error | null) => void) =>
      (file === '/bundled/rclone' ? mocks.execFile : execFile)(file, args, options, done),
  };
});
vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: mocks.encrypt,
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString() }),
  },
}));
vi.mock('./paths', () => ({
  argument: () => undefined,
  resolveRclone: () => ({ binaryPath: '/bundled/rclone' }),
  profileFile: (name: string) => join(mocks.configPath(), '..', name),
}));
vi.mock('./rcloneSupervisor', () => ({
  configEncrypted: async (path: string) => (await readFile(path, 'utf8')).startsWith('RCLONE_ENCRYPT_V0:'),
  managedPaths: () => ({ configPath: mocks.configPath() }),
}));

const whileStopped = vi.fn<(operation: () => Promise<void>, beforeStop?: (running: boolean) => void) => Promise<void>>();
const current = vi.fn();
const daemon = { current, whileStopped } as unknown as RcloneSupervisor;
let directory: string;
beforeEach(async () => {
  vi.resetAllMocks();
  current.mockReturnValue({ daemon: { state: 'stopped' } });
  whileStopped.mockImplementation((operation) => operation());
  directory = await mkdtemp(join(tmpdir(), 'ludyrudy-config-test-'));
  mocks.configPath.mockReturnValue(join(directory, 'rclone.conf'));
  await writeFile(mocks.configPath(), '[photos]\ntype = local\n');
});
afterEach(async () => rm(directory, { recursive: true, force: true }));

function mockRclone(verify: () => void = () => undefined) {
  mocks.execFile.mockImplementation((_binary: string, args: string[], _options: unknown, done: (error: null) => void) => {
    if (args[0] === 'config') writeFileSync(args.at(-1)!, 'RCLONE_ENCRYPT_V0:\n');
    else verify();
    queueMicrotask(() => done(null));
    return {};
  });
}

it('rejects whitespace in a new password before supplying it to rclone', async () => {
  await expect(setConfigPassword(daemon, ` ${randomUUID()} `)).rejects.toThrow('start or end with whitespace');
  expect(mocks.execFile).not.toHaveBeenCalled();
  expect(whileStopped).not.toHaveBeenCalled();
});

it('rejects whitespace without stopping a running daemon for rotation', async () => {
  current.mockReturnValue({ daemon: { state: 'running' } });
  await writeFile(mocks.configPath(), 'RCLONE_ENCRYPT_V0:\n');
  await expect(setConfigPassword(daemon, ` ${randomUUID()}`)).rejects.toThrow('start or end with whitespace');
  expect(whileStopped).not.toHaveBeenCalled();
});

it('permits the untrimmed password when unlocking an existing config', async () => {
  await writeFile(mocks.configPath(), 'RCLONE_ENCRYPT_V0:\n');
  const existing = ` ${randomUUID()} `;
  mocks.execFile.mockImplementation((_binary: string, _args: string[], _options: unknown, done: (error: null) => void) => {
    queueMicrotask(() => done(null));
    return {};
  });
  await setConfigPassword(daemon, existing);
  expect(mocks.execFile.mock.calls[0]?.[2].env.RCLONE_CONFIG_PASS).toBe(existing);
  await expect(readConfigPassword(mocks.configPath())).resolves.toBe(existing);
});

it('rejects whitespace for an already-unlocked config even when stopped', async () => {
  await writeFile(mocks.configPath(), 'RCLONE_ENCRYPT_V0:\n');
  await saveConfigPassword(mocks.configPath(), randomUUID());
  mocks.execFile.mockImplementation((_binary: string, _args: string[], _options: unknown, done: (error: null) => void) => {
    queueMicrotask(() => done(null));
    return {};
  });
  await expect(setConfigPassword(daemon, ` ${randomUUID()}`)).rejects.toThrow('start or end with whitespace');
  expect(mocks.execFile).toHaveBeenCalledTimes(1);
  expect(mocks.execFile.mock.calls[0]?.[1][0]).toBe('listremotes');
});

it('preserves an external edit while verifying the staged config', async () => {
  const updated = '[work]\ntype = local\n';
  mockRclone(() => writeFileSync(mocks.configPath(), updated));

  await expect(setConfigPassword(daemon, randomUUID())).rejects.toThrow(CONFIG_CONFLICT_ERROR);
  expect(await readFile(mocks.configPath(), 'utf8')).toBe(updated);
});

it('rejects encryption while another owner holds the config lease', async () => {
  const lease = await acquireConfigLease(mocks.configPath(), 'daemon');
  try {
    await expect(setConfigPassword(daemon, randomUUID())).rejects.toThrow('Another LudyRudy process');
    expect(mocks.execFile).not.toHaveBeenCalled();
  } finally {
    lease.release();
  }
});

it.each([false, true])('rejects external config publication when the config already existed: %s', async (existed) => {
  const path = mocks.configPath();
  const external = existed ? await readFile(path, 'utf8') : '[work]\ntype = local\n';
  if (!existed) await rm(path);
  const replacement = join(directory, 'external.conf');
  await writeFile(replacement, external);
  mockRclone(() => renameSync(replacement, path));

  await expect(setConfigPassword(daemon, randomUUID())).rejects.toThrow(CONFIG_CONFLICT_ERROR);
  expect(await readFile(path, 'utf8')).toBe(external);
  await expect(readConfigPassword(path)).resolves.toBeNull();
});

it('checks the config again after encrypting an unlock credential', async () => {
  const path = mocks.configPath();
  await writeFile(path, 'RCLONE_ENCRYPT_V0:\n');
  mockRclone();
  mocks.encrypt.mockImplementationOnce(async (value) => {
    await writeFile(path, 'RCLONE_ENCRYPT_V0:\nexternal edit');
    return Buffer.from(value);
  });

  await expect(setConfigPassword(daemon, randomUUID())).rejects.toThrow(CONFIG_CONFLICT_ERROR);
  await expect(readConfigPassword(path)).resolves.toBeNull();
});

it.each([false, true])('retries after an ambiguous journal (encrypted: %s)', async (encrypted) => {
  const path = mocks.configPath();
  const pendingFile = join(directory, `rclone-secret-${digest(resolveCanonicalConfigPath(path))}.pending`);
  const record = JSON.stringify({
    password: randomUUID(), configDigest: digest('staged config'), originalDigest: digest('original config'),
  });
  if (encrypted) await writeFile(path, 'RCLONE_ENCRYPT_V0:\nexternal edit');
  await writeFile(pendingFile, record);
  mockRclone();
  const password = randomUUID();

  if (encrypted) await expect(setConfigPassword(daemon, null)).rejects.toBeInstanceOf(InterruptedConfigPasswordError);
  expect(await readFile(pendingFile, 'utf8')).toBe(record);
  await setConfigPassword(daemon, password);
  expect(mocks.execFile.mock.calls.map(([, args]) => args[0])).toEqual(encrypted ? ['listremotes'] : ['config', 'listremotes']);
  expect(mocks.execFile.mock.lastCall?.[2].env.RCLONE_CONFIG_PASS).toBe(password);
  await expect(readConfigPassword(path)).resolves.toBe(password);
  await expect(readFile(pendingFile)).rejects.toMatchObject({ code: 'ENOENT' });
});
