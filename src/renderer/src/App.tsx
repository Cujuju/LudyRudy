import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type Component } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { Play, RotateCw, Square } from 'lucide-solid';
import type { DataSource } from '@shared/ipc';
import { SYSTEM_THEME } from '@shared/themes';
import { TitleBar } from './components/TitleBar';
import { StatusDot } from './components/ui';
import { useAction } from './lib/actions';
import { needsLocalRclone } from './lib/onboarding';
import { Sidebar, type Page } from './components/Sidebar';
import { applyTheme } from './lib/format';
import { readView, writeView } from './lib/persisted';
import { Browser } from './pages/Browser';
import { Dashboard } from './pages/Dashboard';
import { Logs } from './pages/Logs';
import { Storage } from './pages/Storage';
import { Settings } from './pages/Settings';
import { Transfers } from './pages/Transfers';
import { createAppStore, SETTINGS_SECTIONS, type PageProps, type SettingsSection } from './store';

const PAGES: Record<Page, Component<PageProps>> = { Dashboard, Storage, Browser, Transfers, Logs, Settings };
/** Data each page displays; a stale source shows a notice above that page. */
const PAGE_DATA: Record<Page, readonly DataSource[]> = {
  Dashboard: ['remotes', 'mounts', 'stats', 'bandwidth'], Storage: ['remotes', 'mounts'], Browser: ['remotes'],
  Transfers: ['stats', 'bandwidth'], Logs: [], Settings: [],
};
const STALE_LABELS: Record<DataSource, string> = {
  remotes: 'Remote list', mounts: 'Mounted drives', stats: 'Transfer stats', bandwidth: 'Bandwidth limit',
};
const DAEMON_ICON_SIZE = 15;
const isPage =(value: unknown): value is Page => typeof value === 'string' && Object.hasOwn(PAGES, value);
const isSettingsSection = (value: string): value is SettingsSection => (SETTINGS_SECTIONS as readonly string[]).includes(value);
const isScrollOffset = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function DaemonError(props: { message: string }) {
  const [dismissed, setDismissed] = createSignal(false);
  return (
    <Show when={!dismissed()}>
      <div class="banner error" role="alert">
        <span>{props.message}</span>
        <button type="button" class="text-button" onClick={() => setDismissed(true)}>Dismiss</button>
      </div>
    </Show>
  );
}

export function App(props: { maximized: boolean; onInitialMaximized?: (value: boolean) => void }) {
  const store = createAppStore({ onInitialMaximized: (value) => props.onInitialMaximized?.(value) });
  const action = useAction();
  const daemon = () => store.snapshot()?.daemon;
  const daemonError = () => !action.pending() && (action.message() || daemon()?.error);
  const build = () => store.build();
  const rcloneUpdate = () => store.snapshot()?.prereqs.rcloneUpdate;
  const installing = () => !store.snapshot()?.prereqs.rcloneInstalled &&
    (rcloneUpdate()?.state === 'checking' || rcloneUpdate()?.state === 'downloading');
  const busy = () => installing() || daemon()?.state === 'starting' || action.pending();
  const running = () => daemon()?.state === 'running';
  const attached = () => daemon()?.mode === 'attached';
  const restartLabel = () => attached() && !running() ? 'Reconnect' : 'Restart';
  const status = () => installing() ? 'installing' : !running() && needsLocalRclone(daemon()) && store.snapshot()?.prereqs.rcloneInstalled === false ? 'not installed' : daemon()?.state;
  const saved = readView('page', 'Dashboard', (v): v is Page | 'Mounts' | 'Remotes' => isPage(v) || v === 'Mounts' || v === 'Remotes');
  const [page, setPage] = createSignal<Page>(saved === 'Mounts' || saved === 'Remotes' ? 'Storage' : saved);
  let scroller!: HTMLElement;
  let content!: HTMLDivElement;
  let restoreOffset: number | undefined;
  const collapsed = () => store.settings().general.sidebarCollapsed;
  const sidebarIcons = () => store.settings().general.sidebarIcons;
  const toggle = () => { if (store.ready()) void store.updateGeneral({ sidebarCollapsed: !collapsed() }); };

  createEffect(() => applyTheme(store.settings().general.theme || SYSTEM_THEME, store.prefersDark()));
  const maxScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const restoreScroll = () => {
    if (restoreOffset === undefined) return;
    const max = maxScroll();
    scroller.scrollTop = Math.min(restoreOffset, max);
    if (restoreOffset <= max) restoreOffset = undefined;
  };
  createEffect(on(page, (current) => {
    restoreOffset = readView(`scroll.${current}`, 0, isScrollOffset);
    restoreScroll();
  }));

  function rememberScroll(): void {
    // A restored page can grow after the first daemon response.
    if (restoreOffset !== undefined && scroller.scrollTop >= Math.min(restoreOffset, maxScroll())) return;
    restoreOffset = undefined;
    writeView(`scroll.${page()}`, scroller.scrollTop);
  }

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !event.repeat && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggle();
      }
    };
    const observer = new ResizeObserver(restoreScroll);
    observer.observe(scroller);
    observer.observe(content);
    window.addEventListener('keydown', onKey);
    const unsubOpenSettings = window.api.onOpenSettings((section) => {
      if (isSettingsSection(section)) openSettings(section);
    });
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener('keydown', onKey);
      unsubOpenSettings();
    });
  });

  function navigate(next: Page): void {
    if (next === page()) return;
    rememberScroll();
    if (next === 'Settings') store.setSettingsSection('General');
    writeView('page', setPage(next));
    scroller.focus();
  }

  function openSettings(section: SettingsSection): void {
    navigate('Settings');
    store.setSettingsSection(section);
  }

  return (
    <>
      <TitleBar maximized={props.maximized}>
        <Show when={store.ready() && daemon()}>
          <div class="row daemon-controls">
            <button type="button" class="row build-card" onClick={() => openSettings('Updates')}
              title={`rclone ${status()} · LudyRudy ${build()?.version ?? '—'} · ${build()?.build ?? 'unstamped build'}${build()?.modified ? ' · modified' : ''} · Updates`}>
              <StatusDot state={daemon()!.state} />
              <span class="visually-hidden" aria-live="polite">rclone {status()}</span>
            </button>
            <Show when={running() || !attached()}>
              <button class="icon-button" type="button" aria-label={running() ? 'Stop' : 'Start'} title={running() ? 'Stop' : 'Start'}
                disabled={busy()} onClick={() => void action.run(running() ? window.api.stopDaemon : window.api.startDaemon)}>
                <Show when={running()} fallback={<Play size={DAEMON_ICON_SIZE} fill="currentColor" />}><Square size={DAEMON_ICON_SIZE} fill="currentColor" /></Show>
              </button>
            </Show>
            <button class="icon-button" type="button" aria-label={restartLabel()} title={restartLabel()}
              disabled={busy()} onClick={() => void action.run(window.api.restartDaemon)}>
              <RotateCw size={DAEMON_ICON_SIZE} />
            </button>
          </div>
        </Show>
      </TitleBar>
      <div class="shell-body">
        <Sidebar page={page()} collapsed={collapsed()} icons={sidebarIcons()} mounts={store.snapshot()?.mounts.length ?? 0}
          jobs={store.snapshot()?.jobRuns.filter((run) => run.finishedAt === null).length ?? 0} navigate={navigate}
          toggle={toggle} />
        <Show when={daemonError()} keyed>{(message) => <DaemonError message={message} />}</Show>
        <main class="page" ref={scroller} tabindex="-1" aria-label={page()}
          onScroll={rememberScroll}>
          <div class="page-content" ref={content}>
            <Show
              when={store.ready()}
              fallback={
                <Show when={store.initError()} fallback={<p role="status">Loading LudyRudy…</p>}>
                  {(message) => (
                    <div class="banner error" role="alert">
                      <span>{message()}</span>
                      <button type="button" class="button" disabled={store.initializing()} onClick={() => void store.retryInitialize()}>Retry</button>
                    </div>
                  )}
                </Show>
              }
            >
              <Show when={store.error()}>{(message) => <p class="banner error" role="alert">{message()}</p>}</Show>
              <Show when={store.settingsProblem()}>{(message) => <p class="banner error" role="alert">{message()}</p>}</Show>
              <For each={PAGE_DATA[page()].filter((source) => store.snapshot()?.stale[source])}>{(source) =>
                <p class="banner" role="status">{STALE_LABELS[source]} may be out of date. {store.snapshot()?.stale[source]}</p>}</For>
              <Dynamic component={PAGES[page()]} store={store} navigate={navigate} />
            </Show>
          </div>
        </main>
      </div>
    </>
  );
}
