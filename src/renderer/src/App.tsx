import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type Component } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { DataSource } from '@shared/ipc';
import { SYSTEM_THEME } from '@shared/themes';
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
const isPage = (value: unknown): value is Page => typeof value === 'string' && Object.hasOwn(PAGES, value);
const isSettingsSection = (value: string): value is SettingsSection => (SETTINGS_SECTIONS as readonly string[]).includes(value);
const isScrollOffset = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function App(props: { onInitialMaximized?: (value: boolean) => void }) {
  const store = createAppStore({ onInitialMaximized: (value) => props.onInitialMaximized?.(value) });
  const saved = readView('page', 'Dashboard', (v): v is Page | 'Mounts' | 'Remotes' => isPage(v) || v === 'Mounts' || v === 'Remotes');
  const [page, setPage] = createSignal<Page>(saved === 'Mounts' || saved === 'Remotes' ? 'Storage' : saved);
  const darkMedia = matchMedia('(prefers-color-scheme: dark)');
  const [prefersDark, setPrefersDark] = createSignal(darkMedia.matches);
  let scroller!: HTMLElement;
  let content!: HTMLDivElement;
  let restoreOffset: number | undefined;
  const collapsed = () => store.settings().general.sidebarCollapsed;
  const toggle = () => { if (store.ready()) void store.updateGeneral({ sidebarCollapsed: !collapsed() }); };

  createEffect(() => applyTheme(store.settings().general.theme || SYSTEM_THEME, prefersDark()));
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
    const onTheme = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !event.repeat && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggle();
      }
    };
    const observer = new ResizeObserver(restoreScroll);
    observer.observe(scroller);
    observer.observe(content);
    darkMedia.addEventListener('change', onTheme);
    window.addEventListener('keydown', onKey);
    const unsubOpenSettings = window.api.onOpenSettings((section) => {
      if (isSettingsSection(section)) openSettings(section);
    });
    onCleanup(() => {
      observer.disconnect();
      darkMedia.removeEventListener('change', onTheme);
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
    <div class="shell-body">
      <Sidebar page={page()} collapsed={collapsed()} daemon={store.snapshot()?.daemon} prereqs={store.snapshot()?.prereqs}
        build={store.build()} mounts={store.snapshot()?.mounts.length ?? 0}
        jobs={store.snapshot()?.jobRuns.filter((run) => run.finishedAt === null).length ?? 0} navigate={navigate}
        openUpdates={() => openSettings('Updates')} toggle={toggle} />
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
  );
}
