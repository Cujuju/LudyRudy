import { describe, expect, it } from 'vitest';
import { DRIVE_LETTER_RULE, REMOTE_NAME_RULE, remoteNameProblem, validRemoteName } from './remoteName';

describe('remoteNameProblem', () => {
  it.each(['my drive', 'Résumés 2026-a', 'a-b', 'a - b', 'x_y.z+w@v', 'drive--'])('accepts %j', (name) => {
    expect(remoteNameProblem(name, true)).toBeUndefined();
  });

  it.each(['', ' ', ' drive', 'drive ', '-drive', 'my(drive)', 'a:b', 'a/b', 'a\\b', 'a,b', 'tab\tname', 'line\n'])('rejects %j', (name) => {
    expect(remoteNameProblem(name, false)).toBe(REMOTE_NAME_RULE);
  });

  it('reserves single letters only on Windows hosts', () => {
    expect(remoteNameProblem('c', true)).toBe(DRIVE_LETTER_RULE);
    expect(remoteNameProblem('c', false)).toBeUndefined();
  });

  it('rejects non-strings', () => {
    expect(validRemoteName(undefined, false)).toBe(false);
    expect(validRemoteName(42, false)).toBe(false);
  });
});
