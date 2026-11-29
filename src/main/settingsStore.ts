import { safeStorage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { normalizeSettings, type AppSettings } from '@shared/settings';
import { resolveCanonicalConfigPath } from './configLock';
import { profileFile } from './paths';
import { createSerialQueue } from './serialQueue';

export function writeFileAtomic(file: string, value: Buffer | string, beforeRename?: () => void): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, value, { mode: 0o600, flag: 'wx' });
    beforeRename?.();
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readOptional(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

let current: AppSettings | undefined;
let settingsProblem: string | null = null;
const listeners = new Set<(next: AppSettings, prev: AppSettings) => void>();

export function getSettings(): AppSettings {
  if (current) return current;
  try {
    const file = readOptional(profileFile('settings.json'));
    const stored: unknown = file ? JSON.parse(file.toString('utf8')) : {};
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Expected a settings object.');
    current = normalizeSettings(stored);
  } catch (error) {
    console.error('[settings] Could not read settings.json:', error);
    settingsProblem = 'Could not read settings.json. Repair the file in the app data folder and restart LudyRudy to save changes.';
    current = normalizeSettings(undefined);
  }
  return current;
}

export function getSettingsProblem(): string | null {
  getSettings();
  return settingsProblem;
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const prev = getSettings();
  if (settingsProblem) throw new Error(settingsProblem);
  const next = normalizeSettings({ ...prev, ...patch });
  writeFileAtomic(profileFile('settings.json'), JSON.stringify(next, null, 2));
  current = next;
  for (const listener of listeners) listener(next, prev);
  return next;
}

export function onSettingsChange(listener: (next: AppSettings, prev: AppSettings) => void): void {
  listeners.add(listener);
}

async function requireEncryption(): Promise<void> {
  if (!await safeStorage.isAsyncEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('The OS key store is unavailable.');
  }
}

export const CONFIG_CONFLICT_ERROR = 'The rclone config changed during encryption setup. Try again.';
const POSIX_PERMISSION_BITS = 0o777;
const UNSUPPORTED_HARD_LINK = ['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'];

export class InterruptedConfigPasswordError extends Error {
  constructor() {
    super('The rclone config changed after an interrupted encryption update. Unlock or set the config password again.');
  }
}

export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const secretFile = (path: string) => profileFile(`rclone-secret-${digest(path)}`);

function configSecretFiles(path: string) {
  const configPath = resolveCanonicalConfigPath(path);
  const file = secretFile(configPath);
  return { configPath, file, pendingFile: file + '.pending' };
}

const withSecrets = createSerialQueue();

async function decrypt(data: Buffer): Promise<string> {
  await requireEncryption();
  return (await safeStorage.decryptStringAsync(data)).result;
}

async function encrypt(value: string): Promise<Buffer> {
  await requireEncryption();
  return safeStorage.encryptStringAsync(value);
}

function storeSecret(file: string, encryptedPassword: Buffer | null, assertUnchanged?: () => void): void {
  if (encryptedPassword === null) {
    assertUnchanged?.();
    rmSync(file, { force: true });
  } else writeFileAtomic(file, encryptedPassword, assertUnchanged);
}

function migrateLegacySecret(path: string, configPath: string, file: string, pending: Buffer | null): Buffer | null {
  if (!pending && existsSync(file)) return null;
  if (path === configPath) path = getSettings().daemon.configPath || profileFile('rclone.conf');
  const legacyPath = existsSync(path) ? realpathSync(path) : resolve(path);
  if (legacyPath === configPath || resolveCanonicalConfigPath(legacyPath) !== configPath) return pending;
  const legacy = secretFile(legacyPath);
  const journal = readOptional(legacy + '.pending');
  // Matching journals identify a migration interrupted before its legacy files were retired.
  if (pending && !journal?.equals(pending)) return pending;
  if (!pending && journal) writeFileAtomic(file + '.pending', journal);
  if (!existsSync(file) && existsSync(legacy)) renameSync(legacy, file);
  if (journal) rmSync(legacy + '.pending', { force: true });
  return pending ?? journal;
}

type PendingConfigPassword = { password: string | null; configDigest: string; originalDigest?: string | null; prior?: string };

export function readConfigPassword(path: string): Promise<string | null> {
  return withSecrets(async () => {
    const { configPath, file, pendingFile } = configSecretFiles(path);
    const pending = migrateLegacySecret(path, configPath, file, readOptional(pendingFile));
    if (pending) {
      const { password, configDigest, originalDigest, prior } = JSON.parse(await decrypt(pending)) as PendingConfigPassword;
      const readDigest = () => {
        const config = readOptional(configPath);
        return config ? digest(config) : null;
      };
      const currentDigest = readDigest();
      const assertDigest = () => {
        if (readDigest() !== currentDigest) throw new InterruptedConfigPasswordError();
      };
      if (currentDigest !== null && currentDigest === configDigest) {
        storeSecret(file, password === null ? null : await encrypt(password), assertDigest);
      } else if (currentDigest === originalDigest && prior !== undefined) {
        writeFileAtomic(pendingFile, Buffer.from(prior, 'base64'), assertDigest);
        throw new InterruptedConfigPasswordError();
      } else if (currentDigest !== originalDigest) throw new InterruptedConfigPasswordError();
      rmSync(pendingFile, { force: true });
    }
    const data = readOptional(file);
    if (data) return (await decrypt(data)) || null;
    const legacyFile = profileFile('rclone-secret');
    const legacy = readOptional(legacyFile);
    if (!legacy) return null;
    const password = await decrypt(legacy);
    storeSecret(file, await encrypt(password));
    rmSync(legacyFile, { force: true });
    return password;
  });
}

export async function saveConfigPassword(path: string, password: string | null, assertUnchanged?: () => void): Promise<void> {
  const encryptedPassword = password === null ? null : await encrypt(password);
  return withSecrets(async () => {
    const { file, pendingFile } = configSecretFiles(path);
    storeSecret(file, encryptedPassword, assertUnchanged);
    rmSync(pendingFile, { force: true });
  });
}

function publishNewConfig(stage: string, path: string): void {
  try {
    linkSync(stage, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!(code && UNSUPPORTED_HARD_LINK.includes(code)) && !(process.platform === 'win32' && code === 'EINVAL')) throw error;
    throw new Error('Cannot safely create a new rclone config on a filesystem without atomic link support.');
  }
}

export function replaceConfigWithPassword(path: string, stage: string, password: string | null, options: {
  assertUnchanged: () => void;
  originalDigest: string | null;
  existed: boolean;
  mode?: number;
}): Promise<void> {
  return withSecrets(async () => {
    const { file, pendingFile } = configSecretFiles(path);
    const { assertUnchanged, originalDigest, existed, mode } = options;
    const configDigest = digest(readFileSync(stage));
    const encryptedPassword = password === null ? null : await encrypt(password);
    const previousPending = readOptional(pendingFile);
    const journal = await encrypt(JSON.stringify({ password, configDigest, originalDigest, prior: previousPending?.toString('base64') }));
    writeFileAtomic(pendingFile, journal, assertUnchanged);
    try {
      if (existed && process.platform !== 'win32' && mode !== undefined) chmodSync(stage, mode & POSIX_PERMISSION_BITS);
      assertUnchanged();
      if (existed) renameSync(stage, path);
      else publishNewConfig(stage, path);
    } catch (error) {
      storeSecret(pendingFile, previousPending);
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(CONFIG_CONFLICT_ERROR);
      throw error;
    }
    storeSecret(file, encryptedPassword);
    rmSync(pendingFile, { force: true });
  });
}
