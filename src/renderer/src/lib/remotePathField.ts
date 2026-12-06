import { remotePath } from '@shared/remotePath';
import type { RemoteEntry, RemoteSummary } from '@shared/types';

export type ParsedCryptRemote =
  | { structured: true; targetRemote: string; targetPath: string }
  | { structured: false; raw: string };

export function parseCryptRemoteOption(
  raw: string,
  remotes: readonly RemoteSummary[],
  selfName?: string,
): ParsedCryptRemote {
  if (raw === '') return { structured: true, targetRemote: '', targetPath: '' };
  const colon = raw.indexOf(':');
  if (colon <= 0) return { structured: false, raw };
  const candidate = raw.slice(0, colon);
  const targetPath = raw.slice(colon + 1);
  if (candidate !== selfName && remotes.some((remote) => remote.name === candidate)) {
    return { structured: true, targetRemote: candidate, targetPath };
  }
  return { structured: false, raw };
}

export function formatCryptRemoteOption(targetRemote: string, targetPath: string): string {
  return targetRemote ? `${targetRemote}:${targetPath}` : '';
}

export function initialPickerPath(rawPath: string): string {
  try {
    return remotePath(rawPath, true, null);
  } catch {
    return '';
  }
}

export function pickerFolders(entries: readonly RemoteEntry[], filter: string): RemoteEntry[] {
  const query = filter.trim().toLowerCase();
  return entries
    .filter((entry) => entry.isDir === true && (!query || entry.name.toLowerCase().includes(query)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

export function newFolderTarget(currentPath: string, name: string): string {
  const trimmed = name.trim();
  const clean = remotePath(trimmed, false, null);
  if (clean !== trimmed || clean.includes('/')) throw new Error('Enter a single folder name without slashes.');
  const base = remotePath(currentPath, true, null);
  return base ? `${base}/${clean}` : clean;
}

export function validateTypedRemotePath(value: string, requireSubfolder: boolean): string | null {
  let normalized: string;
  try {
    normalized = remotePath(value, true, null);
  } catch {
    return 'Use forward slashes without a leading slash, backslash, or .. segment.';
  }
  if (requireSubfolder && !normalized.trim()) return 'Choose a bucket or share subfolder for this remote.';
  return null;
}
