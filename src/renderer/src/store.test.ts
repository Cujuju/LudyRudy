import { createRoot } from 'solid-js';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { AppSnapshot, DesktopApi } from '@shared/ipc';
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/settings';
import type { AuthSession, LogLine } from '@shared/types';
import { browserSessionKey, createAppStore, sessionTarget } from './store';

it('keys Browser state on the daemon session and configuration', () => {
  const snapshot = { daemon: { state: 'running', sessionId: 'first', configId: 'config' }, remoteRevision: 0 } as AppSnapshot;
  const key = browserSessionKey(snapshot);
  expect(browserSessionKey({ ...snapshot, daemon: { ...snapshot.daemon, sessionId: 'next' } })).not.toBe(key);
  expect(browserSessionKey({ ...snapshot, daemon: { ...snapshot.daemon, configId: 'other-config' } })).not.toBe(key);
});

it('drops folder IDs and breadcrumb trails from the Browser target when the session changes', () => {
  const target = {
    remote: 'drive',
    path: 'dup/sub',
    id: 'sub-b',
    filename: 'x.txt',
    trail: [{ remote: 'drive', path: 'dup', id: 'b' }, { remote: 'drive', path: 'dup/sub', id: 'sub-b' }],
  };
  expect(sessionTarget(target)).toEqual({ remote: 'drive', path: 'dup/sub', id: undefined, filename: 'x.txt' });
  expect(sessionTarget({ remote: 'drive', path: 'dup', id: 'b', filename: 'x.txt' }))
    .toEqual({ remote: 'drive', path: 'dup', id: undefined, filename: 'x.txt' });
  expect(sessionTarget(undefined)).toBeUndefined();
});

const initial: Awaited<ReturnType<DesktopApi['initialize']>> = {
  settings: DEFAULT_SETTINGS,
  build: { version: '1.0.0', build: 'test', modified: false },
  snapshot: {
    daemon: {
      state: 'stopped', endpoint: null, pid: null, version: null, binaryPath: null, binarySource: 'missing',
      configPath: null, configId: null, sessionId: null, configEncrypted: null, attached: false,
      mode: 'managed', hostPlatform: null, mountTypes: null, error: null,
    },
    prereqs: {
      platform: 'win32', rcloneInstalled: false, rcloneVersion: null, rclonePath: null,
      mountBackend: { available: false, name: 'WinFsp', details: '', installUrl: '' },
    },
    remotes: [], remoteRevision: 0, mounts: [], stats: null, logs: [], stale: {}, jobRuns: [],
  },
  settingsProblem: 'Settings could not be loaded.',
  launchAtLoginSupported: true,
  maximized: true,
};

const pushedSnapshot: AppSnapshot = {
  ...initial.snapshot,
  remoteRevision: 1,
  logs: [{ ts: '2026-01-01T00:00:00.000Z', level: 'info', message: 'Daemon stopped.', source: 'app' }],
};
const pushedSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  general: { ...DEFAULT_SETTINGS.general, sidebarCollapsed: false },
};

function mockListener<T>() {
  const unsubscribe = vi.fn();
  const register = vi.fn<((callback: (value: T) => void) => () => void)>(() => unsubscribe);
  return { register, unsubscribe, emit: (value: T) => register.mock.calls[0]![0](value) };
}

function mountStore(initialize: DesktopApi['initialize']) {
  const snapshot = mockListener<AppSnapshot>();
  const settings = mockListener<AppSettings>();
  const log = mockListener<LogLine>();
  const auth = mockListener<AuthSession>();
  const onInitialMaximized = vi.fn();
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('window', {
    api: { initialize, onSnapshot: snapshot.register, onSettings: settings.register, onLog: log.register, onAuth: auth.register },
  });
  const root = createRoot((dispose) => ({ store: createAppStore({ onInitialMaximized }), dispose }));
  onTestFinished(root.dispose);
  return { ...root, snapshot, settings, listeners: [snapshot, settings, log, auth], onInitialMaximized };
}

afterEach(() => vi.unstubAllGlobals());

it('recovers from a failed startup with one subscription per listener', async () => {
  const failure = new Error('Initialization failed.');
  const firstAttempt = Promise.reject(failure);
  const initialize = vi.fn<DesktopApi['initialize']>().mockReturnValueOnce(firstAttempt).mockResolvedValue(initial);
  const { store, dispose, listeners, snapshot, settings, onInitialMaximized } = mountStore(initialize);
  await Promise.allSettled([firstAttempt]);

  expect(store.initError()).toBe(failure.message);
  expect(store.error()).toBe('');
  expect(store.initializing()).toBe(false);
  expect(store.ready()).toBe(false);
  expect(onInitialMaximized).not.toHaveBeenCalled();

  snapshot.emit(pushedSnapshot);
  settings.emit(pushedSettings);
  expect(store.snapshot()).toBe(pushedSnapshot);
  expect(store.settings()).toBe(pushedSettings);

  const retry = store.retryInitialize();
  expect(store.initError()).toBe('');
  expect(store.initializing()).toBe(true);
  await retry;

  expect(initialize).toHaveBeenCalledTimes(2);
  expect(store.initError()).toBe('');
  expect(store.initializing()).toBe(false);
  expect(store.ready()).toBe(true);
  expect(store.snapshot()).toBe(initial.snapshot);
  expect(store.logs()).toBe(initial.snapshot.logs);
  expect(store.settings()).toBe(initial.settings);
  expect(store.build()).toBe(initial.build);
  expect(store.settingsProblem()).toBe(initial.settingsProblem);
  expect(store.launchAtLoginSupported()).toBe(true);
  expect(onInitialMaximized).toHaveBeenCalledExactlyOnceWith(initial.maximized);

  for (const listener of listeners) {
    expect(listener.register).toHaveBeenCalledTimes(1);
    expect(listener.unsubscribe).not.toHaveBeenCalled();
  }
  dispose();
  for (const listener of listeners) expect(listener.unsubscribe).toHaveBeenCalledTimes(1);
});

it('ignores retries while initialization is in flight and after it succeeds', async () => {
  const response = Promise.resolve(initial);
  const initialize = vi.fn<DesktopApi['initialize']>().mockReturnValue(response);
  const { store } = mountStore(initialize);

  expect(store.initializing()).toBe(true);
  const duplicate = store.retryInitialize();
  expect(initialize).toHaveBeenCalledTimes(1);
  await duplicate;
  await response;

  expect(store.ready()).toBe(true);
  await store.retryInitialize();
  expect(initialize).toHaveBeenCalledTimes(1);
});

it('preserves snapshot and settings pushes received during initialization', async () => {
  const response = Promise.resolve(initial);
  const { store, snapshot, settings } = mountStore(() => response);
  expect(store.initializing()).toBe(true);

  snapshot.emit(pushedSnapshot);
  settings.emit(pushedSettings);
  await response;

  expect(store.ready()).toBe(true);
  expect(store.snapshot()).toBe(pushedSnapshot);
  expect(store.logs()).toBe(pushedSnapshot.logs);
  expect(store.settings()).toBe(pushedSettings);
});

it.each(['fulfills', 'rejects'] as const)('ignores initialization that %s after disposal', async (result) => {
  const response = result === 'fulfills' ? Promise.resolve(initial) : Promise.reject(new Error('Initialization failed.'));
  const initialize = vi.fn<DesktopApi['initialize']>().mockReturnValue(response);
  const { store, dispose, listeners, onInitialMaximized } = mountStore(initialize);
  expect(store.initializing()).toBe(true);
  dispose();
  await Promise.allSettled([response]);

  expect(store.initializing()).toBe(true);
  expect(store.ready()).toBe(false);
  expect(store.initError()).toBe('');
  expect(store.snapshot()).toBeUndefined();
  expect(onInitialMaximized).not.toHaveBeenCalled();
  for (const listener of listeners) expect(listener.unsubscribe).toHaveBeenCalledTimes(1);

  await store.retryInitialize();
  expect(initialize).toHaveBeenCalledTimes(1);
});
