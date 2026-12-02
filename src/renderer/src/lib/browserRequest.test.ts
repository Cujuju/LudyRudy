import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { RemoteEntry, RemoteQuota } from '@shared/types';
import { createBrowserCache, createBrowserRequest } from './browserCache';
import { entry, quota } from './browserCacheTestFixture';

function directoryRequests() {
  const cache = createBrowserCache();
  const list = vi.fn(async (_signal: AbortSignal): Promise<RemoteEntry[]> => []);
  const { request, dispose } = createRoot((dispose) => ({
    dispose, request: createBrowserRequest({
      key: (path: string) => path,
      peek: () => undefined,
      fetch: (path, force, signal) => cache.loadDirectory({ remote: 'drive', path }, list, { force, signal }),
    }, () => true),
  }));
  return { cache, list, request, dispose };
}

describe('Browser requests', () => {
  it('shares a pending reload, aborts it on navigation, and refetches when returning', async () => {
    const { request, dispose, list } = directoryRequests();
    try {
      const first = request.load('a');
      const reload = request.load('a');
      expect(list).toHaveBeenCalledOnce();
      const [signal] = list.mock.calls[0]!;
      expect(signal.aborted).toBe(false);
      const next = request.load('b');
      expect(signal.aborted).toBe(true);
      const back = request.load('a');
      expect(list).toHaveBeenCalledTimes(3);
      await Promise.all([first, reload, next, back]);
    } finally {
      dispose();
    }
  });

  it('keeps a prefetch running until a foreground load joins and then leaves it', async () => {
    const { cache, request, dispose, list } = directoryRequests();
    try {
      cache.prefetchDirectory({ remote: 'drive', path: 'a' }, list);
      const [prefetch] = list.mock.calls[0]!;
      const first = request.load('b');
      const next = request.load('c');
      expect(prefetch.aborted).toBe(false);
      const joined = request.load('a');
      expect(list).toHaveBeenCalledTimes(3);
      expect(prefetch.aborted).toBe(false);
      const left = request.load('b');
      expect(prefetch.aborted).toBe(true);
      await Promise.all([first, next, joined, left]);
    } finally {
      dispose();
    }
  });

  it('shows stale data, shares revalidation, and retains the preview when a request fails', async () => {
    let now = 0;
    let reject!: (error: Error) => void;
    const cache = createBrowserCache({ now: () => now, quotaFreshMs: 10 });
    const loadQuota = vi.fn(() => new Promise<RemoteQuota>((_resolve, fail) => { reject = fail; }));
    const { request, dispose } = createRoot((dispose) => ({
      dispose, request: createBrowserRequest({
        key: (name: string) => name,
        peek: cache.peekQuota,
        fetch: (name, force) => cache.loadQuota(name, loadQuota, { force }),
      }, () => true),
    }));
    try {
      await cache.loadQuota('drive', async () => quota(200));
      now = 11;
      const first = request.load('drive');
      const second = request.load('drive');
      expect(request.current('drive')).toMatchObject({ value: quota(200), loading: true });
      expect(loadQuota).toHaveBeenCalledOnce();
      reject(new Error('Unavailable'));
      await Promise.all([first, second]);
      expect(request.current('drive')).toMatchObject({ value: quota(200), loading: false, error: 'Unavailable' });
    } finally {
      dispose();
    }
  });

  it('ignores obsolete results after navigation, invalidation, deselection and disposal', async () => {
    const cache = createBrowserCache();
    const pending: ((entries: RemoteEntry[]) => void)[] = [];
    const { request, dispose } = createRoot((dispose) => ({
      dispose, request: createBrowserRequest({
        key: (path: string) => path,
        peek: () => undefined,
        fetch: (path, force) => cache.loadDirectory({ remote: 'drive', path }, () =>
          new Promise<RemoteEntry[]>((resolve) => pending.push(resolve)), { force }),
      }, () => true),
    }));
    const first = request.load('first');
    const old = request.load('second');
    cache.invalidateDirectory('drive', 'second');
    const refreshed = request.load('second', true);
    pending[2]!([entry('fresh')]);
    await refreshed;
    pending[0]!([entry('wrong folder')]);
    pending[1]!([entry('stale')]);
    await Promise.all([first, old]);
    expect(request.current('first')).toBeUndefined();
    expect(request.current('second')?.value).toEqual([entry('fresh')]);
    expect(cache.peekDirectory({ remote: 'drive', path: 'second' })?.items).toEqual([entry('fresh')]);
    const deselected = request.load('third');
    await request.load(false);
    pending[3]!([entry('late')]);
    await deselected;
    expect(request.current('third')).toBeUndefined();
    const disposed = request.load('fourth');
    dispose();
    pending[4]!([entry('late')]);
    await disposed;
    expect(request.current('fourth')?.value).toBeUndefined();
  });

  it('retains a confirmed deletion across a failed refresh until a fresh listing arrives', async () => {
    const deleted = entry('deleted');
    const kept = entry('kept');
    const fresh = entry('fresh');
    const fetch = vi.fn<() => Promise<RemoteEntry[]>>().mockResolvedValueOnce([deleted, kept])
      .mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValueOnce([kept, fresh]);
    const { request, dispose } = createRoot((dispose) => ({
      dispose, request: createBrowserRequest({ key: (path: string) => path, peek: () => undefined, fetch }, () => true),
    }));
    try {
      await request.load('docs');
      request.updatePreview('docs', (items) => items.filter((item) => item !== deleted));
      const refresh = request.load('docs', true);
      expect(request.current('docs')).toMatchObject({ value: [kept], loading: true });
      await refresh;
      expect(request.current('docs')).toMatchObject({ value: [kept], loading: false, error: 'HTTP 500' });
      await request.load('docs', true);
      expect(request.current('docs')).toMatchObject({ value: [kept, fresh], loading: false, error: '' });
    } finally {
      dispose();
    }
  });

  it('ignores preview updates for a different directory or an inactive session', async () => {
    let active = true;
    const { request, dispose } = createRoot((dispose) => ({
      dispose, request: createBrowserRequest({
        key: (path: string) => path, peek: () => undefined, fetch: async (path) => [entry(path)],
      }, () => active),
    }));
    const clear = vi.fn(() => []);
    try {
      await request.load('old');
      await request.load('shown');
      request.updatePreview('old', clear);
      active = false;
      request.updatePreview('shown', clear);
      expect(clear).not.toHaveBeenCalled();
      expect(request.current('shown')?.value).toEqual([entry('shown')]);
    } finally {
      dispose();
    }
    active = true;
    request.updatePreview('shown', clear);
    expect(clear).not.toHaveBeenCalled();
  });
});
