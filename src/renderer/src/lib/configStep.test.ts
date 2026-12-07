import { describe, expect, it } from 'vitest';
import { configStepCopy, signInState } from './configStep';

describe('signInState', () => {
  it('treats a sign-in made during the save as fresh, even when the client changed', () => {
    expect(signInState(true, true)).toBe('fresh');
    expect(signInState(true, false)).toBe('fresh');
  });

  it('marks the saved token stale only when the client changed without a new sign-in', () => {
    expect(signInState(false, true)).toBe('stale');
    expect(signInState(false, false)).toBe('existing');
  });
});

describe('configStepCopy', () => {
  it('sends a stale sign-in back to sign in, with no option to keep it', () => {
    const copy = configStepCopy('refresh-token', { editing: true, signIn: 'stale' });
    expect(copy.primary).toEqual({ label: 'Sign in again', kind: 'edit' });
    expect(copy.secondary).toBeUndefined();
  });

  it('finishes with a fresh sign-in instead of asking to sign in again', () => {
    const copy = configStepCopy('refresh-token', { editing: true, signIn: 'fresh' });
    expect(copy.primary).toEqual({ label: 'Finish', kind: 'answer' });
    expect(copy.secondary).toBeUndefined();
  });

  it('keeps an existing sign-in by default and offers to replace it', () => {
    const copy = configStepCopy('refresh-token', { editing: true, signIn: 'existing' });
    expect(copy.primary.kind).toBe('answer');
    expect(copy.secondary).toEqual({ label: 'Sign in again', kind: 'edit' });
  });

  it('offers only answers when the drawer cannot return to editing', () => {
    for (const question of ['shared-client', 'refresh-token', 'shared-drive'] as const) {
      const copy = configStepCopy(question, { editing: false, signIn: 'fresh' });
      expect([copy.primary, copy.secondary].filter(Boolean).every((action) => action?.kind === 'answer')).toBe(true);
    }
  });
});
