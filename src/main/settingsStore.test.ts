import { safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveCanonicalConfigPath } from './configLock';

const mocks = vi.hoisted(() => ({ profileFile: vi.fn<(name: string) => string>() }));
vi.mock('./paths', () => ({ profileFile: mocks.profileFile }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, linkSync: vi.fn(fs.linkSync), writeFileSync: vi.fn(fs.writeFileSync) };
});
vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async (value: string) => Buffer.from(value),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString() }),
  },
}));

let directory: string;
beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(join(tmpdir(), 'ludyrudy-settings-test-'));
  mocks.profileFile.mockImplementation((name) => join(directory, name));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

it.each(['{invalid json', '42'])('preserves unreadable settings and reports recovery', async (source) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const file = join(directory, 'settings.json');
  await writeFile(file, source);
  const { getSettings, getSettingsProblem, updateSettings } = await import('./settingsStore');
  const defaults = getSettings();
  expect(getSettingsProblem()).toContain('Repair the file');
  expect(() => updateSettings({ general: { ...defaults.general, sidebarCollapsed: true } })).toThrow('Repair the file');
  expect(await readFile(file, 'utf8')).toBe(source);
});

it('creates settings when no prior settings file exists', async () => {
  const { getSettings, getSettingsProblem, updateSettings } = await import('./settingsStore');
  const general = { ...getSettings().general, sidebarCollapsed: true };
  expect(updateSettings({ general }).general).toEqual(general);
  expect(getSettingsProblem()).toBeNull();
  expect(await readdir(directory)).toEqual(['settings.json']);
});

it.each([false, true])('preserves a prior journal on a replacement conflict (after journaling: %s)', async (afterJournaling) => {
  const { digest, InterruptedConfigPasswordError, readConfigPassword, replaceConfigWithPassword } = await import('./settingsStore');
  const path = join(directory, 'rclone.conf');
  const stage = join(directory, 'staged.conf');
  const pending = join(directory, `rclone-secret-${digest(resolveCanonicalConfigPath(path))}.pending`);
  await writeFile(path, 'external edit');
  await writeFile(stage, 'staged change');
  const prior = JSON.stringify({ password: null, configDigest: digest('prior staged config') });
  await writeFile(pending, prior);
  const conflict = new Error('config changed');
  let interrupted: Buffer | undefined;
  const assertUnchanged = vi.fn<() => void>(() => {
    interrupted = readFileSync(pending);
    throw conflict;
  });
  if (afterJournaling) assertUnchanged.mockImplementationOnce(() => undefined);

  await expect(replaceConfigWithPassword(path, stage, randomUUID(), {
    assertUnchanged, originalDigest: digest('original config'), existed: true,
  })).rejects.toBe(conflict);
  expect(await readFile(path, 'utf8')).toBe('external edit');
  expect(await readFile(pending, 'utf8')).toBe(prior);
  expect(interrupted?.toString() === prior).toBe(!afterJournaling);
  await writeFile(path, 'original config');
  await writeFile(pending, interrupted!);
  await expect(readConfigPassword(path)).rejects.toBeInstanceOf(InterruptedConfigPasswordError);
  expect(await readFile(pending, 'utf8')).toBe(prior);
});

it.each([false, true])('leaves the config untouched when publication fails (unsupported links: %s)', async (unsupported) => {
  const { CONFIG_CONFLICT_ERROR, replaceConfigWithPassword } = await import('./settingsStore');
  const path = join(directory, 'rclone.conf');
  const stage = join(directory, 'staged.conf');
  await writeFile(stage, 'staged config');
  if (unsupported) vi.mocked(linkSync).mockImplementationOnce(() => { throw Object.assign(new Error(), { code: 'ENOTSUP' }); });
  await expect(replaceConfigWithPassword(path, stage, randomUUID(), {
    assertUnchanged: vi.fn().mockImplementationOnce(() => undefined).mockImplementationOnce(() => {
      if (!unsupported) writeFileSync(path, 'external config', { flag: 'wx' });
    }),
    originalDigest: null, existed: false,
  })).rejects.toThrow(unsupported ? 'Cannot safely create a new rclone config on a filesystem without atomic link support.' : CONFIG_CONFLICT_ERROR);
  if (!unsupported) expect(await readFile(path, 'utf8')).toBe('external config');
  expect(await readdir(directory)).toEqual(unsupported ? ['staged.conf'] : ['rclone.conf', 'staged.conf']);
});

function editConfigDuringTempWrite(path: string): void {
  const write = vi.mocked(writeFileSync).getMockImplementation()!;
  vi.mocked(writeFileSync).mockImplementationOnce((...args) => {
    write(...args);
    write(path, 'external edit');
  });
}

it('rechecks the config after writing the temporary unlock credential', async () => {
  const { saveConfigPassword } = await import('./settingsStore');
  const path = join(directory, 'rclone.conf');
  await writeFile(path, 'encrypted config');
  editConfigDuringTempWrite(path);
  await expect(saveConfigPassword(path, randomUUID(), () => {
    if (readFileSync(path, 'utf8') !== 'encrypted config') throw new Error('config changed');
  })).rejects.toThrow('config changed');
  expect(await readdir(directory)).toEqual(['rclone.conf']);
});

it.skipIf(process.platform !== 'win32')('migrates a differently cased legacy credential and journal on a canonical lookup', async () => {
  const { digest, getSettings, InterruptedConfigPasswordError, readConfigPassword, updateSettings } = await import('./settingsStore');
  const path = join(directory, 'rclone.conf');
  const configured = join(directory, 'RCLONE.conf');
  await writeFile(path, 'external edit');
  updateSettings({ daemon: { ...getSettings().daemon, configPath: configured } });
  const legacy = join(directory, `rclone-secret-${digest(realpathSync(configured))}`);
  const canonical = join(directory, `rclone-secret-${digest(resolveCanonicalConfigPath(path))}`);
  expect(legacy).not.toBe(canonical);
  const journal = JSON.stringify({ password: null, configDigest: digest('staged config') });
  await Promise.all([writeFile(legacy, 'prior credential'), writeFile(legacy + '.pending', journal)]);
  await expect(readConfigPassword(resolveCanonicalConfigPath(path))).rejects.toBeInstanceOf(InterruptedConfigPasswordError);
  expect(await readFile(canonical, 'utf8')).toBe('prior credential');
  expect(await readFile(canonical + '.pending', 'utf8')).toBe(journal);
  await expect(readFile(legacy)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(legacy + '.pending')).rejects.toMatchObject({ code: 'ENOENT' });
});

it.skipIf(process.platform === 'win32')('preserves the original POSIX permission bits', async () => {
  const { digest, replaceConfigWithPassword } = await import('./settingsStore');
  const path = join(directory, 'rclone.conf');
  const stage = join(directory, 'staged.conf');
  const mode = 0o640;
  await writeFile(path, 'original config', { mode });
  await writeFile(stage, 'staged config', { mode: 0o600 });
  await replaceConfigWithPassword(path, stage, null, {
    assertUnchanged: () => undefined, originalDigest: digest('original config'), existed: true, mode: (await stat(path)).mode,
  });
  expect((await stat(path)).mode & 0o777).toBe(mode);
});

it.each([
  ['staged config', 'committed'],
  ['original config', 'abandoned'],
  ['external edit', 'conflict'],
  ['staged config', 'edited during recovery'],
  ['staged config', 'edited before rename'],
  ['external edit', 'legacy conflict'],
])('recovers a journal with %s on disk (%s)', async (config, outcome) => {
  const { digest, InterruptedConfigPasswordError, readConfigPassword, saveConfigPassword } = await import('./settingsStore');
  const path = join(directory, 'rclone.conf');
  const password = randomUUID();
  const original = randomUUID();
  await writeFile(path, config);
  await saveConfigPassword(path, original);
  const file = join(directory, `rclone-secret-${digest(resolveCanonicalConfigPath(path))}`);
  const pendingFile = file + '.pending';
  const originalDigest = outcome === 'legacy conflict' ? undefined : digest('original config');
  const record = JSON.stringify({ password, configDigest: digest('staged config'), originalDigest });
  await writeFile(pendingFile, record);
  if (outcome === 'edited during recovery') vi.spyOn(safeStorage, 'encryptStringAsync').mockImplementationOnce(async (value) => {
    await writeFile(path, 'external edit');
    return Buffer.from(value);
  });
  if (outcome === 'edited before rename') editConfigDuringTempWrite(path);
  if (outcome === 'committed' || outcome === 'abandoned') {
    const expected = outcome === 'committed' ? password : original;
    await expect(readConfigPassword(path)).resolves.toBe(expected);
    expect(await readFile(file, 'utf8')).toBe(expected);
    await expect(readFile(pendingFile)).rejects.toMatchObject({ code: 'ENOENT' });
  } else {
    await expect(readConfigPassword(path)).rejects.toBeInstanceOf(InterruptedConfigPasswordError);
    expect(await readFile(pendingFile, 'utf8')).toBe(record);
    expect(await readFile(file, 'utf8')).toBe(original);
  }
});
