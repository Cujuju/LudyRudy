import { describe, expect, it } from 'vitest';
import { configStepCopy } from './configStep';

describe('configStepCopy', () => {
  it('sends a changed OAuth client back to sign in, with no option to keep the old sign-in', () => {
    const copy = configStepCopy('refresh-token', { editing: true, clientChanged: true });
    expect(copy.primary).toEqual({ label: 'Sign in again', kind: 'edit' });
    expect(copy.secondary).toBeUndefined();
  });

  it('keeps the sign-in by default when the client is unchanged', () => {
    const copy = configStepCopy('refresh-token', { editing: true, clientChanged: false });
    expect(copy.primary.kind).toBe('answer');
    expect(copy.secondary).toEqual({ label: 'Sign in again', kind: 'edit' });
  });

  it('offers only answers when the drawer cannot return to editing', () => {
    for (const question of ['shared-client', 'refresh-token', 'shared-drive'] as const) {
      const copy = configStepCopy(question, { editing: false, clientChanged: false });
      expect([copy.primary, copy.secondary].filter(Boolean).every((action) => action?.kind === 'answer')).toBe(true);
    }
  });
});
