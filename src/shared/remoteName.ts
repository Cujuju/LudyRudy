// Mirrors rclone fs/fspath configNameRe; \w is spelled out because JS \w is ASCII-only.
export const REMOTE_NAME_PATTERN = '[\\p{L}\\p{N}_.+@]+(?:[ -]+[\\p{L}\\p{N}_.+@-]+)*';
const VALID_REMOTE_NAME = new RegExp(`^(?:${REMOTE_NAME_PATTERN})$(?![\\s\\S])`, 'u');
// A one-letter name reads as a drive letter in Windows paths, e.g. `c:`.
const DRIVE_LETTER = /^[a-z]$/i;

export const REMOTE_NAME_RULE = 'Use letters, numbers, spaces and _ - . + @. Don’t start with - or a space, or end with a space.';
export const DRIVE_LETTER_RULE = 'A single letter is reserved for Windows drives.';
export const DUPLICATE_REMOTE = 'A remote with that name already exists.';

export function remoteNameProblem(name: unknown, windows: boolean): string | undefined {
  if (typeof name !== 'string' || !VALID_REMOTE_NAME.test(name)) return REMOTE_NAME_RULE;
  if (windows && DRIVE_LETTER.test(name)) return DRIVE_LETTER_RULE;
  return undefined;
}

export const validRemoteName = (name: unknown, windows: boolean): name is string => !remoteNameProblem(name, windows);
