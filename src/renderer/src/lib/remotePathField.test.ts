import { describe, expect, it } from 'vitest';
import type { RemoteSummary } from '@shared/types';
import { entry } from './browserCacheTestFixture';
import {
  formatCryptRemoteOption, initialPickerPath, newFolderTarget, parseCryptRemoteOption, pickerFolders, validateTypedRemotePath,
} from './remotePathField';

describe('parseCryptRemoteOption', () => {
  const remotes: RemoteSummary[] = [
    { name: 'smb', type: 'smb' }, { name: 'named-local', type: 'local' }, { name: 'gdrive', type: 'drive' },
  ].map((remote) => ({
    ...remote, source: 'file' as const, isCrypt: false, usesSharedClient: remote.type === 'drive', targetRemote: null, targetPath: null,
    filenameEncryption: null, directoryNameEncryption: null, config: {},
  }));

  it('starts with empty structured fields', () => {
    expect(parseCryptRemoteOption('', remotes)).toEqual({ structured: true, targetRemote: '', targetPath: '' });
  });

  it.each(['', 'Share/vault:archive', '..', 'Share\\vault'])('keeps configured remote draft %j structured', (targetPath) => {
    expect(parseCryptRemoteOption(`smb:${targetPath}`, remotes)).toEqual({
      structured: true, targetRemote: 'smb', targetPath,
    });
  });

  it.each(['smb,case_insensitive=false:Share', ':smb:Share', 'C:\\vault', '/tmp/vault', 'missing:vault'])(
    'preserves raw options for %j', (raw) => {
      expect(parseCryptRemoteOption(raw, remotes)).toEqual({ structured: false, raw });
    },
  );

  it.each(['named-local:/tmp/vault', 'gdrive:\\Personal-Drive', 'smb:Share\\vault'])(
    'flags unsupported saved paths %j for raw fallback validation', (raw) => {
      const parsed = parseCryptRemoteOption(raw, remotes);
      expect(parsed.structured).toBe(true);
      if (parsed.structured) expect(validateTypedRemotePath(parsed.targetPath, false)).not.toBeNull();
    },
  );

  it('preserves a self-reference as raw input', () => {
    const raw = 'smb:Share';
    expect(parseCryptRemoteOption(raw, remotes, 'smb')).toEqual({ structured: false, raw });
  });
});

it('formats the selected remote and preserves its path', () => {
  expect(formatCryptRemoteOption('smb', 'Share/vault:archive')).toBe('smb:Share/vault:archive');
  expect(formatCryptRemoteOption('smb', '')).toBe('smb:');
  expect(formatCryptRemoteOption('', 'Share')).toBe('');
});

it('normalizes the initial picker path and falls back to root for invalid paths', () => {
  expect(initialPickerPath('./Share//vault/')).toBe('Share/vault');
  expect(initialPickerPath('')).toBe('');
  expect(initialPickerPath('Share\\vault')).toBe('');
});

it('filters and sorts folders by case-insensitive name and numeric order', () => {
  const tenth = { ...entry('folder 10'), isDir: true };
  const second = { ...entry('Folder 2'), isDir: true };
  const archive = { ...entry('Archive'), isDir: true };
  const file = entry('folder 1');
  const entries = [tenth, archive, file, second];

  expect(pickerFolders(entries, '  fOlDer ')).toEqual([second, tenth]);
  expect(pickerFolders(entries, ' ')).toEqual([archive, second, tenth]);
  expect(entries).toEqual([tenth, archive, file, second]);
});

describe('newFolderTarget', () => {
  it('appends a trimmed folder name to the normalized parent', () => {
    expect(newFolderTarget('', ' vault ')).toBe('vault');
    expect(newFolderTarget('./Share//parent/', 'vault')).toBe('Share/parent/vault');
  });

  it.each(['parent/child', 'folder/', 'parent\\child', ' ', '..'])('rejects invalid folder names %j', (name) => {
    expect(() => newFolderTarget('Share', name)).toThrow();
  });
});

describe('validateTypedRemotePath', () => {
  it('accepts a folder path and only accepts root when allowed', () => {
    expect(validateTypedRemotePath('Share/vault', true)).toBeNull();
    expect(validateTypedRemotePath('', false)).toBeNull();
    expect(validateTypedRemotePath('./', true)).toBe('Choose a bucket or share subfolder for this remote.');
  });

  it('requires a bucket or share subfolder for whitespace-only input while preserving nonblank spaces', () => {
    expect(validateTypedRemotePath('   ', true)).toBe('Choose a bucket or share subfolder for this remote.');
    expect(validateTypedRemotePath(' vault', true)).toBeNull();
  });

  it.each(['Share\\vault', '/Share', 'Share/../vault'])('rejects invalid remote paths %j', (path) => {
    expect(validateTypedRemotePath(path, false)).toBe('Use forward slashes without a leading slash, backslash, or .. segment.');
  });
});
