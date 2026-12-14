import { batch, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { LOG_CAPACITY, type AuthSession, type DaemonScope, type DaemonStatus, type DirectoryRef, type LogLine } from '@shared/types';
import type { Page } from './components/Sidebar';
import type { BuildInfo } from '@shared/buildInfo';
import type { AppSnapshot } from '@shared/ipc';
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/settings';
import { errorMessage } from './lib/actions';
import { browseDirectory } from './lib/browse';
import { BROWSER_VIEW_KEY, browserLocation, createBrowserCache, isBrowserView, type BrowserView } from './lib/browserCache';
import type { BrowserTarget } from './lib/browserNavigation';
import { recordSpeed, type SpeedSample } from './lib/speedHistory';
import { readView } from './lib/persisted';

export const SETTINGS_SECTIONS = ['General', 'Appearance', 'Daemon & Security', 'Notifications', 'Updates', 'About'] as const;
export type SettingsSection = typeof SETTINGS_SECTIONS[number];

export function getDaemonScope(status?: DaemonStatus): DaemonScope | null {
  return status?.sessionId ? { sessionId: status.sessionId, configId: status.configId } : null;
}

export function browserSessionKey(value?: AppSnapshot) {
  return value?.daemon.state === 'running'
    ? JSON.stringify([value.daemon.sessionId, value.daemon.configId, value.remoteRevision]) : undefined;
}

// Main issues folder IDs per Browser session; a new session resolves the target by path again.
export function sessionTarget<T extends BrowserTarget>(target: T | undefined): T | undefined {
  if (!target) return undefined;
  const next = { ...target, id: undefined };
  delete next.trail;
  return next;
}

export interface AppStoreOptions { onInitialMaximized?: (maximized: boolean) => void }

export function createAppStore(options?: AppStoreOptions) {
  const api = window.api;
  const darkMedia = matchMedia('(prefers-color-scheme: dark)');
  const [prefersDark, setPrefersDark] = createSignal(darkMedia.matches);
  const onTheme = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
  darkMedia.addEventListener('change', onTheme);
  onCleanup(() => darkMedia.removeEventListener('change', onTheme));
  const [settings, setSettings] = createSignal(DEFAULT_SETTINGS);
  const [settingsSection, setSettingsSection] = createSignal<SettingsSection>('General');
  const [build, setBuild] = createSignal<BuildInfo>();
  const [speeds, setSpeeds] = createSignal<SpeedSample[]>([]);
  const [snapshot, setSnapshot] = createSignal<AppSnapshot>();
  const daemonScope = createMemo(() => getDaemonScope(snapshot()?.daemon), null, {
    equals: (previous, next) => previous?.sessionId === next?.sessionId && previous?.configId === next?.configId,
  });
  const [logs, setLogs] = createSignal<LogLine[]>([]);
  const [auth, setAuth] = createSignal<AuthSession>();
  const [browserTarget, setBrowserTarget] = createSignal<BrowserTarget>();
  const [launchAtLoginSupported, setLaunchAtLoginSupported] = createSignal(false);
  const [settingsProblem, setSettingsProblem] = createSignal<string | null>(null);
  const [error, setError] = createSignal('');
  const [initError, setInitError] = createSignal('');
  const [initializing, setInitializing] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [refreshing, setRefreshing] = createSignal(false);
  const browserCache = createBrowserCache();
  let disposed = false;
  let snapshotVersion = 0;
  let settingsVersion = 0;
  const browserKey = createMemo(() => browserSessionKey(snapshot()));
  const browserSession = createMemo(() => ({ key: browserKey() }));

  const reportError = (cause: unknown) => setError(errorMessage(cause));
  const applySnapshot = (value: AppSnapshot) => {
    const nextKey = browserSessionKey(value);
    if (nextKey !== untrack(browserKey)) {
      browserCache.clear();
      const target = untrack(browserTarget);
      if (target?.id !== undefined || target?.trail !== undefined) setBrowserTarget(sessionTarget(target));
      if (nextKey !== undefined) {
        const location = browserLocation(sessionTarget(target) ?? readView<BrowserView | undefined>(BROWSER_VIEW_KEY, undefined, isBrowserView), value.remotes);
        if (location) browserCache.prefetchDirectory(location, (signal) => browseDirectory(location, signal));
      }
    }
    const previous = untrack(snapshot);
    const reset = value.daemon.sessionId !== previous?.daemon.sessionId || (value.stats?.bytes ?? 0) < (previous?.stats?.bytes ?? 0);
    setSpeeds((history) => value.daemon.state === 'running' && value.stats && !value.stale.stats
      ? recordSpeed(reset ? [] : history, Date.now(), value.stats.speed) : []);
    setSnapshot(value);
  };

  onMount(() => {
    const dispose = [
      api.onSnapshot((value) => {
        snapshotVersion += 1;
        applySnapshot(value);
        if (!untrack(ready)) setLogs(value.logs);
      }),
      api.onLog((entry) => setLogs((lines) => [entry, ...lines].slice(0, LOG_CAPACITY))),
      api.onAuth(setAuth),
      api.onSettings((value) => { settingsVersion += 1; setSettings(value); }),
    ];
    onCleanup(() => {
      disposed = true;
      for (const unsubscribe of dispose) unsubscribe();
    });
    void retryInitialize();
  });

  async function retryInitialize(): Promise<void> {
    if (disposed || ready() || initializing()) return;
    const startSnapshotVersion = snapshotVersion;
    const startSettingsVersion = settingsVersion;
    batch(() => {
      setInitError('');
      setInitializing(true);
    });
    try {
      const initial = await api.initialize();
      if (disposed) return;
      if (snapshotVersion === startSnapshotVersion) {
        applySnapshot(initial.snapshot);
        setLogs(initial.snapshot.logs);
      }
      if (settingsVersion === startSettingsVersion) setSettings(initial.settings);
      options?.onInitialMaximized?.(initial.maximized);
      setBuild(initial.build);
      setSettingsProblem(initial.settingsProblem);
      setLaunchAtLoginSupported(initial.launchAtLoginSupported);
      setReady(true);
    } catch (cause) {
      if (!disposed) setInitError(errorMessage(cause));
    } finally {
      if (!disposed) setInitializing(false);
    }
  }

  async function updateGeneral(patch: Partial<AppSettings['general']>): Promise<void> {
    if (settingsProblem()) return;
    setError('');
    try {
      await api.updateGeneral(patch);
    } catch (cause) {
      reportError(cause);
    }
  }

  async function updateUpdates(patch: Partial<AppSettings['updates']>): Promise<void> {
    if (settingsProblem()) return;
    setError('');
    try {
      await api.updateUpdates(patch);
    } catch (cause) {
      reportError(cause);
    }
  }

  async function refresh(): Promise<void> {
    if (refreshing()) return;
    setRefreshing(true);
    setError('');
    try {
      await api.refresh();
    } catch (cause) {
      reportError(cause);
    } finally {
      setRefreshing(false);
    }
  }

  return { settings, prefersDark, browserSession, daemonScope, settingsSection, setSettingsSection, build, snapshot, speeds, logs, auth, browserTarget, setBrowserTarget,
    browserCache, launchAtLoginSupported, ready, settingsProblem, initError, initializing, retryInitialize, error, refreshing, updateGeneral, updateUpdates, refresh };
}

export type AppStore = ReturnType<typeof createAppStore>;
export interface PageProps { store: AppStore; navigate: (page: Page) => void }
