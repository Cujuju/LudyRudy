import { renderToString } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('lucide-solid', () => {
  const Icon = () => null;
  return { Copy: Icon, Minus: Icon, Square: Icon, X: Icon };
});
vi.mock('./App', () => ({ App: () => null }));

beforeEach(() => vi.stubGlobal('navigator', { platform: 'Win32' }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function expectFallback(html: string, message: string, bridgeAvailable: boolean) {
  const titleBar = html.match(/<header\b[^>]*\bclass="titlebar(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/header>/)?.[1];
  expect(titleBar).toBeDefined();
  for (const label of ['Minimize', 'Maximize', 'Close']) {
    const button = titleBar?.match(new RegExp(`<button\\b[^>]*\\baria-label="${label}"[^>]*>`))?.[0];
    expect(button, label).toBeDefined();
    expect(/\sdisabled\b/.test(button ?? ''), label).toBe(!bridgeAvailable && label !== 'Close');
  }
  const alert = html.match(/<div\b[^>]*\brole="alert"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  expect(alert).toContain(message);
  expect(html).toMatch(/<button\b[^>]*>Reload<\/button>/);
}

it('loads and renders a fallback when the preload bridge is missing', async () => {
  vi.stubGlobal('window', {});
  vi.resetModules();
  const { Root, PRELOAD_UNAVAILABLE_MESSAGE } = await import('./Root');
  const onError = vi.fn();
  const renderApp = vi.fn();
  const html = renderToString(() => <Root renderApp={renderApp} onError={onError} />);

  expectFallback(html, PRELOAD_UNAVAILABLE_MESSAGE, false);
  expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: PRELOAD_UNAVAILABLE_MESSAGE }));
  expect(renderApp).not.toHaveBeenCalled();
});

it('keeps window controls enabled and reports a render failure to the supplied handler', async () => {
  vi.stubGlobal('window', { api: { platform: 'win32' } });
  const { Root } = await import('./Root');
  const error = new Error('App failed to render.');
  const onError = vi.fn();
  const html = renderToString(() => <Root renderApp={() => { throw error; }} onError={onError} />);

  expectFallback(html, error.message, true);
  expect(onError).toHaveBeenCalledExactlyOnceWith(error);
});

it('reports a render failure through the default reporter', async () => {
  vi.stubGlobal('window', { api: { platform: 'win32' } });
  const reportError = vi.fn();
  vi.stubGlobal('reportError', reportError);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { Root } = await import('./Root');
  const error = new Error('App failed to render.');
  const html = renderToString(() => <Root renderApp={() => { throw error; }} />);

  expectFallback(html, error.message, true);
  expect(consoleError).toHaveBeenCalledExactlyOnceWith(error);
  expect(reportError).toHaveBeenCalledExactlyOnceWith(error);
});
