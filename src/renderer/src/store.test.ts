import { expect, it } from 'vitest';
import type { AppSnapshot } from '@shared/ipc';
import { browserSessionKey, sessionTarget } from './store';

it('keys Browser state on the daemon session and configuration', () => {
  const snapshot = { daemon: { state: 'running', sessionId: 'first', configId: 'config' }, remoteRevision: 0 } as AppSnapshot;
  const key = browserSessionKey(snapshot);
  expect(browserSessionKey({ ...snapshot, daemon: { ...snapshot.daemon, sessionId: 'next' } })).not.toBe(key);
  expect(browserSessionKey({ ...snapshot, daemon: { ...snapshot.daemon, configId: 'other-config' } })).not.toBe(key);
});

it('drops folder IDs from the Browser target when the session changes', () => {
  const target = { remote: 'drive', path: 'dup', id: 'b', filename: 'x.txt' };
  expect(sessionTarget(target)).toEqual({ remote: 'drive', path: 'dup', id: undefined, filename: 'x.txt' });
  expect(sessionTarget(undefined)).toBeUndefined();
});
