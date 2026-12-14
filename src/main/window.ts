import { app, BrowserWindow, nativeTheme, screen } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_NAME } from '@shared/app';
import { EVENTS, NOTICE_OVERLAY_ARG } from '@shared/ipc';
import { resolveTheme } from '@shared/themes';
import { HOUR_CYCLE_ARG } from '@shared/timeFormat';
import { systemHourCycle } from './hourCycle';
import { appIconPath, profileFile } from './paths';
import { getSettings, writeFileAtomic } from './settingsStore';

const DEFAULT_BOUNDS = { width: 1120, height: 760 };
const MIN_WIDTH = 760;
const MIN_HEIGHT = 520;
const SAVE_DELAY_MS = 400;
const DEV_LOAD_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000];
const DEV_TRANSIENT_LOAD_ERRORS = new Set([
  'ERR_NETWORK_CHANGED', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_TIMED_OUT',
  'ERR_CONNECTION_ABORTED', 'ERR_CONNECTION_CLOSED', 'ERR_EMPTY_RESPONSE',
]);
const MAX_CRASH_RECOVERIES = 3;
const isMac = process.platform === 'darwin';
// Center the 14px macOS controls in the 32px title bar.
const TRAFFIC_LIGHTS = { x: 18, y: 9 };

type Delivery = [channel: string, payload: unknown];
let window: { win: BrowserWindow; show: () => void; send: (...delivery: Delivery) => void } | null = null;
const loadTimers = new Map<BrowserWindow, NodeJS.Timeout>();
let quitting = false;
let canHideToTray = false;
export const enableTrayHiding = () => { canHideToTray = true; };
export const isQuitting = () => quitting;
export const markQuitting = () => {
  quitting = true;
  for (const timer of loadTimers.values()) clearTimeout(timer);
  loadTimers.clear();
};
export const mainWindow = () => window?.win ?? null;
const background = () => resolveTheme(getSettings().general.theme, nativeTheme.shouldUseDarkColors).palette.background;
export const syncWindowBackground = () => window?.win.setBackgroundColor(background());

function loadState(): { bounds: Electron.Rectangle | Electron.Size; maximized: boolean } {
  try {
    const { x, y, width, height, maximized } = JSON.parse(readFileSync(profileFile('window-state.json'), 'utf8')) as Electron.Rectangle & { maximized?: boolean };
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < MIN_WIDTH || height < MIN_HEIGHT) {
      return { bounds: DEFAULT_BOUNDS, maximized: false };
    }
    const visible = Number.isSafeInteger(x) && Number.isSafeInteger(y) && screen.getAllDisplays().some(({ workArea }) =>
      x >= workArea.x && x < workArea.x + workArea.width && y >= workArea.y && y < workArea.y + workArea.height,
    );
    return { bounds: visible ? { x, y, width, height } : { width, height }, maximized: maximized === true };
  } catch {
    return { bounds: DEFAULT_BOUNDS, maximized: false };
  }
}

const ozonePlatform = app.commandLine.getSwitchValue('ozone-platform');
export const noticeOverlaySupported = process.platform !== 'linux' || (
  ozonePlatform === 'x11' || (ozonePlatform !== 'wayland' && process.env.XDG_SESSION_TYPE !== 'wayland' && !process.env.WAYLAND_DISPLAY)
);

export function rendererPreferences(): Electron.WebPreferences {
  return {
    preload: join(import.meta.dirname, '../preload/index.cjs'),
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    additionalArguments: [HOUR_CYCLE_ARG + (systemHourCycle() ?? ''), ...(noticeOverlaySupported ? [NOTICE_OVERLAY_ARG] : [])],
  };
}

function normalizeFileUrlDrive(url: string): string {
  return process.platform === 'win32' ? url.replace(/^file:\/\/\/[a-zA-Z]:/, (prefix) => prefix.toLowerCase()) : url;
}

const devRendererUrl = () => !app.isPackaged && process.env.ELECTRON_RENDERER_URL;
type RendererState = 'loading' | 'ready' | 'failed';
type LoadRendererPageOptions = { verifyMount?: boolean; onStateChange?: (state: RendererState) => void };
export function loadRendererPage(win: BrowserWindow, page: 'index.html' | 'notice.html', options?: LoadRendererPageOptions) {
  const serverUrl = devRendererUrl();
  const devPage = serverUrl ? new URL(page, serverUrl).href : undefined;
  const pageUrl = devPage ?? pathToFileURL(join(import.meta.dirname, '../renderer', page)).href;
  const allowedPage = devPage ? pageUrl : normalizeFileUrlDrive(pageUrl);
  const contents = win.webContents;
  const active = () => !quitting && !win.isDestroyed();
  const stateChanged = options?.onStateChange;
  let retries = 0;
  let crashRecoveries = 0;
  let generation = 0;
  let loadInFlight = false;
  const isCurrent = (attempt: number) => active() && generation === attempt;

  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Recovery and Vite can request a renderer-initiated reload.
  contents.on('will-navigate', (event) => {
    const url = devPage ? event.url : normalizeFileUrlDrive(event.url);
    if (url !== allowedPage) event.preventDefault();
  });
  if (devPage) {
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      console.error(`[window] ${page} did-fail-load ${description} (${code}) at ${url} (main frame: ${isMainFrame})`);
    });
    contents.on('console-message', (details) => {
      if (details.level === 'error') {
        console.error(`[window] ${page} ${details.sourceId}:${details.lineNumber}: ${details.message}`);
      }
    });
  }
  win.once('closed', () => {
    clearTimeout(loadTimers.get(win));
    loadTimers.delete(win);
  });
  function scheduleLoad(delay = 0) {
    loadTimers.set(win, setTimeout(() => {
      loadTimers.delete(win);
      void load();
    }, delay));
  }
  function fail(error: unknown, retryable: boolean) {
    const delay = retryable ? DEV_LOAD_RETRY_DELAYS_MS[retries] : undefined;
    if (delay === undefined) {
      const message = retryable ? 'Dev load retries exhausted for' : 'Could not load';
      console.error(`[window] ${message} ${page}:`, error);
      stateChanged?.('failed');
      return;
    }
    retries++;
    console.warn(`[window] Retrying ${page} in ${delay} ms:`, error);
    scheduleLoad(delay);
  }
  async function verifyMount(attempt: number) {
    try {
      if (!await contents.executeJavaScript("Boolean(document.querySelector('#root')?.firstElementChild)")) {
        throw new Error('Renderer did not mount in #root');
      }
    } catch (error) {
      if (isCurrent(attempt)) fail(error, true);
      return;
    }
    if (!isCurrent(attempt)) return;
    retries = 0;
    stateChanged?.('ready');
  }
  async function load() {
    if (!active()) return;
    const attempt = ++generation;
    loadInFlight = true;
    stateChanged?.('loading');
    try {
      await win.loadURL(pageUrl);
    } catch (error) {
      if (!isCurrent(attempt)) return;
      const code = (error as NodeJS.ErrnoException | null)?.code ?? (error instanceof Error ? error.message.split(' ')[0] : undefined);
      if (code !== 'ERR_ABORTED') fail(error, Boolean(devPage && code && DEV_TRANSIENT_LOAD_ERRORS.has(code)));
      return;
    } finally {
      if (generation === attempt) loadInFlight = false;
    }
    if (devPage && options?.verifyMount && isCurrent(attempt)) await verifyMount(attempt);
  }

  if (options?.verifyMount && devPage) {
    contents.on('did-start-navigation', (details) => {
      if (!active() || loadInFlight || !details.isMainFrame || details.isSameDocument || details.url !== devPage) return;
      generation++;
      stateChanged?.('loading');
    });
    contents.on('did-finish-load', () => {
      if (active() && !loadInFlight && !loadTimers.has(win)) void verifyMount(generation);
    });
  } else if (!devPage && stateChanged) {
    contents.on('did-finish-load', () => { if (active() && loadInFlight) stateChanged('ready'); });
  }

  function onRenderProcessGone(_event: Electron.Event, { reason }: Electron.RenderProcessGoneDetails) {
    if (reason === 'clean-exit' || !active()) return;
    console.error(`[window] Renderer process gone for ${page}: ${reason}`);
    generation++;
    loadInFlight = false;
    stateChanged?.('loading');
    if (loadTimers.has(win)) return;
    if (crashRecoveries >= MAX_CRASH_RECOVERIES) {
      console.error(`[window] Renderer crash recoveries exhausted for ${page}`);
      stateChanged?.('failed');
      return;
    }
    crashRecoveries++;
    retries = 0;
    scheduleLoad();
  }
  function retry() {
    retries = 0;
    crashRecoveries = 0;
    void load();
  }
  retry();
  return { onRenderProcessGone, retry };
}

export function showMainWindow(): void {
  if (quitting) return;
  if (window) window.show();
  else createMainWindow();
}

export function showWindowAndSend(channel: string, payload?: unknown): void {
  showMainWindow();
  window?.send(channel, payload);
}

export function createActivationGate(onShow: () => void = showMainWindow) {
  let state: 'initializing' | 'pending' | 'initialized' = 'initializing';
  return {
    activate() { if (state === 'initialized') onShow(); else state = 'pending'; },
    markInitialized() {
      const shouldShow = state === 'pending';
      state = 'initialized';
      if (shouldShow) onShow();
    },
  };
}

export function createMainWindow(startMinimized = false): void {
  const { bounds, maximized } = loadState();
  const win = new BrowserWindow({
    ...bounds, minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT, show: false,
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: TRAFFIC_LIGHTS } : { frame: false }),
    title: APP_NAME, icon: appIconPath(), backgroundColor: background(), webPreferences: rendererPreferences(),
  });
  let saveTimer: NodeJS.Timeout | undefined;
  let pendingMaximize = maximized;
  let readyToShow = false;
  let hasForegrounded = false;
  let pendingPresentation: 'show' | 'minimize' | undefined = startMinimized ? 'minimize' : 'show';
  let rendererState: RendererState = 'loading';
  const waitForDevMount = Boolean(devRendererUrl());
  const deliveries: Delivery[] = [];
  const present = () => {
    if (!pendingPresentation || quitting || win.isDestroyed() || !readyToShow) return;
    if (waitForDevMount && rendererState === 'loading') return;
    const presentation = pendingPresentation;
    pendingPresentation = undefined;
    if (presentation === 'minimize') {
      if (!canHideToTray) {
        win.show();
        win.minimize();
      }
      return;
    }
    hasForegrounded = true;
    if (win.isMinimized()) win.restore();
    win.show();
    if (pendingMaximize) {
      pendingMaximize = false;
      win.maximize();
    }
    win.focus();
  };
  const show = () => {
    pendingPresentation = 'show';
    if (rendererState === 'failed') retry();
    else present();
  };
  const send = (...delivery: Delivery) => {
    if (quitting || win.isDestroyed()) return;
    if (rendererState === 'ready') win.webContents.send(...delivery);
    else deliveries.push(delivery);
  };
  window = { win, show, send };
  const save = () => {
    clearTimeout(saveTimer);
    try {
      writeFileAtomic(profileFile('window-state.json'), JSON.stringify({ ...win.getNormalBounds(), maximized: pendingMaximize || win.isMaximized() }));
    } catch (error) {
      console.error('[window] Could not save bounds:', error);
    }
  };
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
  };
  win.setMenuBarVisibility(false);
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('maximize', () => send(EVENTS.onMaximized, true));
  win.on('unmaximize', () => send(EVENTS.onMaximized, false));
  win.on('close', (event) => {
    save();
    if (!quitting && canHideToTray && getSettings().general.closeToTray) {
      event.preventDefault();
      pendingPresentation = undefined; win.hide();
    }
  });
  win.on('minimize', () => { if (canHideToTray && getSettings().general.minimizeToTray) { pendingPresentation = undefined; win.hide(); } });
  win.on('restore', () => { if (!hasForegrounded) show(); });
  win.on('closed', () => {
    window = null;
    clearTimeout(saveTimer);
    if (!quitting && !isMac) app.quit();
  });
  win.once('ready-to-show', () => { readyToShow = true; present(); });
  const { onRenderProcessGone, retry } = loadRendererPage(win, 'index.html', {
    verifyMount: true,
    onStateChange(state) {
      rendererState = state;
      present();
      if (state === 'ready') for (const delivery of deliveries.splice(0)) send(...delivery);
    },
  });
  win.webContents.on('render-process-gone', onRenderProcessGone);
}
