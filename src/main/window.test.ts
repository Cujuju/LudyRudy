import type { BrowserWindow } from 'electron';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { app, general, readFileSync, writeFileAtomic } = vi.hoisted(() => ({
  app: {
    isPackaged: false, commandLine: { getSwitchValue: () => '' }, quit: vi.fn(),
    getAppPath: () => process.cwd(), getPath: () => process.cwd(),
  },
  general: { theme: 'system', closeToTray: false, minimizeToTray: false },
  readFileSync: vi.fn(),
  writeFileAtomic: vi.fn(),
}));
vi.mock('electron', () => ({ app, BrowserWindow: MockWindow, nativeTheme: { shouldUseDarkColors: false } }));
vi.mock('node:fs', async (importOriginal) => ({ ...await importOriginal<typeof import('node:fs')>(), readFileSync }));
vi.mock('./settingsStore', () => ({
  getSettings: () => ({ general }),
  writeFileAtomic,
}));
vi.mock('./hourCycle', () => ({ systemHourCycle: () => null }));

const DEV_SERVER = 'http://127.0.0.1:5174/';
const RETRY_DELAYS = [250, 500, 1000, 2000, 4000];
const NORMAL_BOUNDS = { x: 20, y: 20, width: 1120, height: 760 };

const loadURL = vi.fn<(url: string) => Promise<void>>();
const executeJavaScript = vi.fn<(code: string) => Promise<boolean>>();
class MockWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    executeJavaScript, setWindowOpenHandler: vi.fn(), send: vi.fn(), isLoadingMainFrame: vi.fn(() => false),
  });
  loadURL = vi.fn(async (url: string) => {
    await loadURL(url);
    if (url.startsWith('file:')) this.webContents.emit('did-finish-load');
  });
  loadFile = vi.fn<(filePath: string) => Promise<void>>(async () => {});
  minimized = false;
  maximized = false;
  isMinimized = () => this.minimized;
  isMaximized = () => this.maximized;
  isDestroyed = vi.fn(() => false);
  getNormalBounds = () => NORMAL_BOUNDS;
  setMenuBarVisibility = vi.fn();
  show = vi.fn();
  hide = vi.fn();
  focus = vi.fn();
  minimize = vi.fn(() => { this.minimized = true; this.emit('minimize'); });
  restore = vi.fn(() => { this.minimized = false; this.emit('restore'); });
  maximize = vi.fn(() => { this.maximized = true; this.emit('maximize'); });
}

let windows: typeof import('./window');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv('ELECTRON_RENDERER_URL', undefined);
  general.closeToTray = false;
  loadURL.mockReset().mockResolvedValue(undefined);
  executeJavaScript.mockReset().mockResolvedValue(true);
  readFileSync.mockReset().mockReturnValue(JSON.stringify({ width: NORMAL_BOUNDS.width, height: NORMAL_BOUNDS.height }));
  writeFileAtomic.mockClear();
  windows = await import('./window');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  app.isPackaged = false;
});

function loadWindow(page: 'index.html' | 'notice.html') {
  const win = new MockWindow();
  windows.loadRendererPage(win as unknown as BrowserWindow, page);
  const blocked = (url: string) => {
    const preventDefault = vi.fn();
    win.webContents.emit('will-navigate', { url, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  return { win, blocked };
}

function createWindow(startMinimized = false) {
  windows.createMainWindow(startMinimized);
  return windows.mainWindow() as unknown as MockWindow;
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const networkChanged = () => Object.assign(new Error('ERR_NETWORK_CHANGED (-21) loading page'), { code: 'ERR_NETWORK_CHANGED' });

it('binds the Vite development server to IPv4 loopback', async () => {
  const { default: config } = await import('../../electron.vite.config');
  expect(config({ command: 'serve', mode: 'development' }).renderer?.server?.host).toBe('127.0.0.1');
});

it.each(['index.html', 'notice.html'] as const)('allows dev reloads of only the configured %s page', (page) => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  const { win, blocked } = loadWindow(page);
  const url = DEV_SERVER + page;
  expect(win.loadURL).toHaveBeenCalledWith(url);
  expect(blocked(url)).toBe(false);
  expect(blocked(DEV_SERVER + (page === 'index.html' ? 'notice.html' : 'index.html'))).toBe(true);
  expect(blocked(url + '?other')).toBe(true);
  expect(blocked('https://example.com/' + page)).toBe(true);
});

it.each([false, true])('allows reloads of only the loaded file (packaged=%s)', (packaged) => {
  app.isPackaged = packaged;
  vi.stubEnv('ELECTRON_RENDERER_URL', packaged ? DEV_SERVER : undefined);
  const { win, blocked } = loadWindow('index.html');
  expect(win.loadFile).not.toHaveBeenCalled();
  expect(win.loadURL).toHaveBeenCalledOnce();
  const [loadedUrl] = win.loadURL.mock.calls[0]!;
  expect(loadedUrl).toBe(pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href);
  expect(blocked(loadedUrl)).toBe(false);
  if (process.platform === 'win32') {
    const alternateDriveUrl = new URL(loadedUrl);
    alternateDriveUrl.pathname = alternateDriveUrl.pathname.replace(/^\/[a-z]:/i, (drive) =>
      drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase(),
    );
    expect(blocked(alternateDriveUrl.href)).toBe(false);
  }
  expect(blocked('file:///renderer/index.html')).toBe(true);
  expect(blocked(new URL('notice.html', loadedUrl).href)).toBe(true);
  expect(blocked(loadedUrl + '?other')).toBe(true);
  expect(blocked(loadedUrl + '#other')).toBe(true);
  expect(blocked(DEV_SERVER + 'index.html')).toBe(true);
});

it.each(['index.html', 'notice.html'] as const)('retries transient dev loads of %s with backoff', async (page) => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  loadURL.mockRejectedValueOnce(networkChanged()).mockRejectedValueOnce(networkChanged());
  const { win } = loadWindow(page);
  await settle();
  expect(loadURL).toHaveBeenCalledOnce();
  for (const [index, delay] of RETRY_DELAYS.slice(0, 2).entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(loadURL).toHaveBeenCalledTimes(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(loadURL).toHaveBeenCalledTimes(index + 2);
  }
  expect(warn).toHaveBeenCalledTimes(2);
  for (const event of ['will-navigate', 'did-fail-load', 'console-message']) expect(win.webContents.listenerCount(event)).toBe(1);
  expect(win.webContents.setWindowOpenHandler).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('logs exhausted dev load retries and stops', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  loadURL.mockRejectedValue(networkChanged());
  loadWindow('notice.html');
  await vi.runAllTimersAsync();
  expect(loadURL).toHaveBeenCalledTimes(RETRY_DELAYS.length + 1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('Dev load retries exhausted'), expect.any(Error));
  expect(vi.getTimerCount()).toBe(0);
});

it('leaves superseded ERR_ABORTED navigation alone', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  loadURL.mockRejectedValueOnce(new Error('ERR_ABORTED (-3) loading page'));
  const win = createWindow();
  win.emit('ready-to-show');
  await vi.runAllTimersAsync();
  expect(loadURL).toHaveBeenCalledOnce();
  expect(win.show).not.toHaveBeenCalled();
  win.webContents.emit('did-start-navigation', { url: DEV_SERVER + 'index.html', isMainFrame: true, isSameDocument: false });
  win.webContents.emit('did-finish-load');
  await settle();
  expect(win.show).toHaveBeenCalledOnce();
});

it.each(['closed', 'quitting', 'destroyed'])('stops retrying when the window is %s', async (reason) => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  loadURL.mockRejectedValue(networkChanged());
  const { win } = loadWindow('notice.html');
  await settle();
  expect(vi.getTimerCount()).toBe(1);
  if (reason === 'closed') win.emit('closed');
  else if (reason === 'quitting') windows.markQuitting();
  else win.isDestroyed.mockReturnValue(true);
  if (reason !== 'destroyed') expect(vi.getTimerCount()).toBe(0);
  await vi.runAllTimersAsync();
  expect(loadURL).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['blank', 'throws'])('retries a dev mount probe that %s and shows only after mount', async (failure) => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  if (failure === 'blank') executeJavaScript.mockResolvedValueOnce(false);
  else executeJavaScript.mockRejectedValueOnce(new Error('script failed'));
  const win = createWindow();
  win.emit('ready-to-show');
  await settle();
  expect(win.show).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
  expect(loadURL).toHaveBeenCalledTimes(2);
  expect(executeJavaScript).toHaveBeenCalledWith("Boolean(document.querySelector('#root')?.firstElementChild)");
  expect(win.show).toHaveBeenCalledOnce();
});

it('presents the native window after exhausting blank mount retries', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  executeJavaScript.mockResolvedValue(false);
  const win = createWindow();
  win.emit('ready-to-show');
  await vi.runAllTimersAsync();
  expect(executeJavaScript).toHaveBeenCalledTimes(RETRY_DELAYS.length + 1);
  expect(loadURL).toHaveBeenCalledTimes(RETRY_DELAYS.length + 1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('Dev load retries exhausted'), expect.any(Error));
  expect(win.show).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['dev', 'disk'])('limits renderer crash recovery from %s and ignores clean exit', async (mode) => {
  if (mode === 'dev') vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const win = createWindow();
  const load = loadURL;
  await settle();
  win.webContents.emit('render-process-gone', {}, { reason: 'clean-exit' });
  await settle();
  expect(load).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
  for (let recovery = 1; recovery <= 3; recovery++) {
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    await settle();
    expect(load).toHaveBeenCalledTimes(recovery + 1);
  }
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await vi.runAllTimersAsync();
  expect(load).toHaveBeenCalledTimes(4);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('crashed'));
  expect(error).toHaveBeenCalledWith(expect.stringContaining('crash recoveries exhausted'));
});

it('coalesces a crash with an existing dev load retry', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  loadURL.mockRejectedValueOnce(networkChanged());
  const win = createWindow();
  await settle();
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]! - 1);
  expect(loadURL).toHaveBeenCalledOnce();
  await vi.runAllTimersAsync();
  expect(loadURL).toHaveBeenCalledTimes(2);
  expect(executeJavaScript).toHaveBeenCalledOnce();
});

it.each(['dev', 'disk'])('logs error console and failed loads only for dev pages (%s)', (mode) => {
  if (mode === 'dev') vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { win } = loadWindow('index.html');
  const sourceId = DEV_SERVER + 'src/main.tsx';
  win.webContents.emit('console-message', { level: 'warning', message: 'ignored', sourceId, lineNumber: 12 });
  win.webContents.emit('console-message', { level: 'error', message: 'bad module', sourceId, lineNumber: 12 });
  win.webContents.emit('did-fail-load', {}, -21, 'ERR_NETWORK_CHANGED', DEV_SERVER + 'index.html', true);
  if (mode === 'dev') {
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`${sourceId}:12: bad module`));
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`ERR_NETWORK_CHANGED (-21) at ${DEV_SERVER}index.html`));
  } else expect(error).not.toHaveBeenCalled();
});

function savedMaximized() {
  readFileSync.mockReturnValue(JSON.stringify({ width: NORMAL_BOUNDS.width, height: NORMAL_BOUNDS.height, maximized: true }));
}

it('restores maximized state on the first native foreground show', () => {
  savedMaximized();
  const win = createWindow();
  expect(win.maximize).not.toHaveBeenCalled();
  win.emit('ready-to-show');
  expect(win.show).toHaveBeenCalledOnce();
  expect(win.maximize).toHaveBeenCalledOnce();
  windows.showMainWindow();
  expect(win.maximize).toHaveBeenCalledOnce();
});

it.each(['tray-hidden', 'no tray'])('keeps a %s login start unmaximized until foregrounded', (mode) => {
  savedMaximized();
  if (mode === 'tray-hidden') windows.enableTrayHiding();
  const win = createWindow(true);
  win.emit('ready-to-show');
  expect(win.maximize).not.toHaveBeenCalled();
  expect(win.minimize).toHaveBeenCalledTimes(mode === 'tray-hidden' ? 0 : 1);
  expect(win.show).toHaveBeenCalledTimes(mode === 'tray-hidden' ? 0 : 1);
  win.emit('close', { preventDefault: vi.fn() });
  expect(writeFileAtomic).toHaveBeenCalledWith(expect.any(String), JSON.stringify({ ...NORMAL_BOUNDS, maximized: true }));
  if (mode === 'tray-hidden') windows.showMainWindow();
  else win.restore();
  expect(win.maximize).toHaveBeenCalledOnce();
  windows.showMainWindow();
  expect(win.maximize).toHaveBeenCalledOnce();
});

it('queues an early foreground request and IPC across dev retry backoff', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  savedMaximized();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  loadURL.mockRejectedValueOnce(networkChanged());
  const win = createWindow(true);
  await settle();
  expect(win.webContents.isLoadingMainFrame()).toBe(false);
  windows.showWindowAndSend('open-settings', 'Updates');
  expect(win.show).not.toHaveBeenCalled();
  win.emit('ready-to-show');
  expect(win.show).not.toHaveBeenCalled();
  expect(win.maximize).not.toHaveBeenCalled();
  expect(win.webContents.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
  expect(win.minimize).not.toHaveBeenCalled();
  expect(win.show).toHaveBeenCalledOnce();
  expect(win.maximize).toHaveBeenCalledOnce();
  expect(win.webContents.send.mock.calls.filter(([channel]) => channel === 'open-settings')).toEqual([['open-settings', 'Updates']]);
});

it('keeps a tray-hidden window hidden when reopened during dev reload backoff', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  general.closeToTray = true;
  windows.enableTrayHiding();
  const win = createWindow();
  win.emit('ready-to-show');
  await settle();
  expect(win.show).toHaveBeenCalledOnce();
  win.emit('close', { preventDefault: vi.fn() });
  expect(win.hide).toHaveBeenCalledOnce();

  executeJavaScript.mockResolvedValueOnce(false);
  win.webContents.emit('did-start-navigation', { url: DEV_SERVER + 'index.html', isMainFrame: true, isSameDocument: false });
  win.webContents.emit('did-finish-load');
  await settle();
  expect(vi.getTimerCount()).toBe(1);
  windows.showWindowAndSend('open-settings', 'Updates');
  expect(win.show).toHaveBeenCalledOnce();
  expect(win.webContents.send).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
  expect(win.show).toHaveBeenCalledTimes(2);
  expect(win.webContents.send).toHaveBeenCalledExactlyOnceWith('open-settings', 'Updates');
});

it('cancels a queued foreground request when closed to the tray during dev reload backoff', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  general.closeToTray = true;
  windows.enableTrayHiding();
  const win = createWindow();
  win.emit('ready-to-show');
  await settle();

  executeJavaScript.mockResolvedValueOnce(false);
  win.webContents.emit('did-start-navigation', { url: DEV_SERVER + 'index.html', isMainFrame: true, isSameDocument: false });
  win.webContents.emit('did-finish-load');
  await settle();
  windows.showMainWindow();
  expect(win.show).toHaveBeenCalledOnce();
  win.emit('close', { preventDefault: vi.fn() });
  expect(win.hide).toHaveBeenCalledOnce();

  await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
  expect(loadURL).toHaveBeenCalledTimes(2);
  expect(win.show).toHaveBeenCalledOnce();
});

it('starts a fresh dev retry cycle when opened from the tray after mount retries exhaust', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_SERVER);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  executeJavaScript.mockResolvedValue(false);
  windows.enableTrayHiding();
  const win = createWindow(true);
  win.emit('ready-to-show');
  await vi.runAllTimersAsync();
  const exhaustedAttempts = RETRY_DELAYS.length + 1;
  expect(loadURL).toHaveBeenCalledTimes(exhaustedAttempts);
  expect(win.show).not.toHaveBeenCalled();

  executeJavaScript.mockResolvedValue(true).mockResolvedValueOnce(false);
  windows.showMainWindow();
  await settle();
  expect(loadURL).toHaveBeenCalledTimes(exhaustedAttempts + 1);
  expect(win.show).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
  expect(loadURL).toHaveBeenCalledTimes(exhaustedAttempts + 2);
  expect(win.show).toHaveBeenCalledOnce();
});

it('defers activation during startup and overrides login minimization when initialized', () => {
  const gate = windows.createActivationGate();
  const events = new EventEmitter();
  events.on('activate', gate.activate);
  events.on('second-instance', gate.activate);
  events.emit('second-instance');
  expect(windows.mainWindow()).toBeNull();
  const win = createWindow(true);
  gate.markInitialized();
  expect(win.show).not.toHaveBeenCalled();
  win.emit('ready-to-show');
  expect(win.minimize).not.toHaveBeenCalled();
  expect(win.show).toHaveBeenCalledOnce();
  events.emit('activate');
  expect(win.show).toHaveBeenCalledTimes(2);
});

it('flushes pending activations once initialization completes', () => {
  const onShow = vi.fn();
  const gate = windows.createActivationGate(onShow);
  gate.activate();
  gate.activate();
  expect(onShow).not.toHaveBeenCalled();
  gate.markInitialized();
  gate.markInitialized();
  expect(onShow).toHaveBeenCalledOnce();
});
