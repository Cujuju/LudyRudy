import type { BrowserWindow } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { loadRendererPage } from './window';

const app = vi.hoisted(() => ({ isPackaged: false, commandLine: { getSwitchValue: () => '' } }));
vi.mock('electron', () => ({ app }));
vi.mock('./settingsStore', () => ({}));

const DEV_SERVER = 'http://localhost:5174/';
type NavigationEvent = { url: string; preventDefault: () => void };

afterEach(() => {
  vi.unstubAllEnvs();
  app.isPackaged = false;
});

function loadWindow(page: 'index.html' | 'notice.html') {
  const on = vi.fn<(name: string, listener: (event: NavigationEvent) => void) => void>();
  const win = {
    webContents: { on, setWindowOpenHandler: vi.fn() },
    loadURL: vi.fn(async () => {}),
    loadFile: vi.fn(async () => {}),
  };
  loadRendererPage(win as unknown as BrowserWindow, page);
  const [name, listener] = on.mock.calls[0]!;
  expect(name).toBe('will-navigate');
  const blocked = (url: string) => {
    const preventDefault = vi.fn();
    listener({ url, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  return { win, blocked };
}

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

it.each([false, true])('blocks renderer navigation when loading from disk (packaged=%s)', (packaged) => {
  app.isPackaged = packaged;
  vi.stubEnv('ELECTRON_RENDERER_URL', packaged ? DEV_SERVER : undefined);
  const { win, blocked } = loadWindow('index.html');
  expect(win.loadFile).toHaveBeenCalledOnce();
  expect(win.loadURL).not.toHaveBeenCalled();
  expect(blocked('file:///renderer/index.html')).toBe(true);
  expect(blocked(DEV_SERVER + 'index.html')).toBe(true);
});
