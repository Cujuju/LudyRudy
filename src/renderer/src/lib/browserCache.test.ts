import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { RemoteEntry, RemoteQuota } from '@shared/types';
import { editedRemotePath, parentRemotePath, remotePath } from '@shared/remotePath';
import { browserLocation, createBrowserCache, createBrowserRequest, directoryKey } from './browserCache';

const entry = (name: string): RemoteEntry => ({
  path: name, name, size: 128, mimeType: 'text/plain', modTime: '2026-01-01T00:00:00Z', isDir: false,
});

const quota = (used: number): RemoteQuota => ({
  total: 1000, used, free: 1000 - used, trashed: 0, other: 0,
});

describe('browserLocation', () => {
  const remotes = [{ name: 'backup' }, { name: 'drive' }];
  const target = { remote: 'drive', path: 'docs' };

  it('keeps the folder when its remote exists', () => {
    expect(browserLocation(target, remotes)).toEqual(target);
  });

  it('falls back to the first remote root when the target remote is missing', () => {
    expect(browserLocation(target, [remotes[0]!])).toEqual({ remote: 'backup', path: '' });
  });

  it('returns no location when there are no remotes', () => {
    expect(browserLocation(target, [])).toBeUndefined();
  });

  it('uses the first remote root when no target is set', () => {
    expect(browserLocation(undefined, remotes)).toEqual({ remote: 'backup', path: '' });
  });
});

describe('Browser requests', () => {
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
        fetch: (path, force) => cache.loadDirectory('drive', path, () =>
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
    expect(cache.peekDirectory('drive', 'second')?.items).toEqual([entry('fresh')]);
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

describe('browserCache', () => {
  it('preserves unchanged parent segments when a textarea normalizes carriage returns', () => {
    expect(editedRemotePath('a\n/b\n//./new', 'a\r\n/b\r/old', 'darwin')).toBe('a\r\n/b\r/new');
    expect(editedRemotePath('other/b\n/new', 'a\r\n/b\r/old', 'darwin')).toBe('other/b\n/new');
    expect(editedRemotePath('a\n/child', 'a\r\n/', 'darwin')).toBe('a\r\n/child');
  });
  it('invalidates canonical paths without treating literal backslashes as separators', async () => {
    const cache = createBrowserCache();
    const backslash = 'parent/with\\slash';
    await cache.loadDirectory('drive', backslash, async () => []);
    await cache.loadDirectory('drive', 'parent/with/slash', async () => []);
    expect(cache.peekDirectory('drive', 'parent//./with\\slash/')).toBeDefined();
    cache.invalidatePrefix('drive', 'parent//./with\\slash/');
    expect(cache.peekDirectory('drive', backslash)).toBeUndefined();
    expect(cache.peekDirectory('drive', 'parent/with/slash')).toBeDefined();
  });

  it('preserves POSIX literals and guards relative path traversal and the root', () => {
    const literal = 'a/with\\slash\r\n.txt';
    expect(remotePath(literal, false, 'darwin')).toBe(literal);
    expect(() => remotePath(literal, false, 'win32')).toThrow('Invalid remote path');
    expect(() => remotePath(literal, false, null)).toThrow('Invalid remote path');
    expect(() => remotePath('/a')).toThrow('Invalid remote path');
    expect(() => remotePath('a/../b')).toThrow('Invalid remote path');
    expect(() => remotePath('a/\0')).toThrow('Invalid remote path');
    expect(remotePath('././', true)).toBe('');
    expect(() => remotePath('././')).toThrow('below the remote root');
  });

  it('returns fresh cached listings without re-fetching and marks them stale after TTL', async () => {
    let clock = 1_000;
    const cache = createBrowserCache({ now: () => clock, directoryFreshMs: 10_000 });
    const fetchDir = vi.fn(async () => [entry('a.txt')]);

    await expect(cache.loadDirectory('drive', '', fetchDir)).resolves.toEqual([entry('a.txt')]);
    expect(cache.peekDirectory('drive', '')).toEqual({ items: [entry('a.txt')], fresh: true });
    await expect(cache.loadDirectory('drive', '', fetchDir)).resolves.toEqual([entry('a.txt')]);
    expect(fetchDir).toHaveBeenCalledTimes(1);

    clock += 10_000;
    expect(cache.peekDirectory('drive', '')).toEqual({ items: [entry('a.txt')], fresh: false });
    await cache.loadDirectory('drive', '', fetchDir);
    expect(fetchDir).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent requests for the same directory', async () => {
    let resolveFetch!: (items: RemoteEntry[]) => void;
    const fetchDir = vi.fn(() => new Promise<RemoteEntry[]>((resolve) => { resolveFetch = resolve; }));
    const cache = createBrowserCache();

    const first = cache.loadDirectory('drive', 'docs', fetchDir);
    const second = cache.loadDirectory('drive', 'docs', fetchDir);
    expect(fetchDir).toHaveBeenCalledTimes(1);

    resolveFetch([entry('docs/spec.md')]);
    await expect(Promise.all([first, second])).resolves.toEqual([[entry('docs/spec.md')], [entry('docs/spec.md')]]);
  });

  it('skips fresh and pending directories without taking a prefetch slot', async () => {
    const cache = createBrowserCache();
    const fetchDir = vi.fn(async () => []);
    await cache.loadDirectory('drive', 'fresh', async () => []);
    const pending = cache.loadDirectory('drive', 'pending', async () => []);

    cache.prefetchDirectory('drive', 'fresh', fetchDir);
    cache.prefetchDirectory('drive', 'pending', fetchDir);
    expect(fetchDir).not.toHaveBeenCalled();

    cache.prefetchDirectory('drive', 'uncached', fetchDir);
    expect(fetchDir).toHaveBeenCalledOnce();
    await Promise.all([pending, cache.loadDirectory('drive', 'uncached', fetchDir)]);
  });

  it.each(['success', 'failure'])('drops prefetches when full and frees the slot after %s', async (outcome) => {
    const cache = createBrowserCache();
    const fetchFirst = vi.fn(async () => {
      if (outcome === 'failure') throw new Error('Prefetch failed');
      return [entry('first.txt')];
    });
    const fetchNext = vi.fn(async () => []);
    cache.prefetchDirectory('drive', 'first', fetchFirst);
    expect(fetchFirst).toHaveBeenCalledOnce();
    cache.prefetchDirectory('drive', 'next', fetchNext);
    expect(fetchNext).not.toHaveBeenCalled();

    await new Promise<void>((resolve) => { setTimeout(resolve); });
    expect(fetchNext).not.toHaveBeenCalled();
    cache.prefetchDirectory('drive', 'next', fetchNext);
    expect(fetchNext).toHaveBeenCalledOnce();
    await cache.loadDirectory('drive', 'next', fetchNext);
  });

  it('keeps a forced refresh result when superseded requests complete later', async () => {
    const cache = createBrowserCache();
    let resolveListing!: (value: RemoteEntry[]) => void;
    let resolveQuota!: (value: RemoteQuota) => void;

    const listing = cache.loadDirectory('drive', '', () => new Promise((resolve) => { resolveListing = resolve; }));
    const capacity = cache.loadQuota('drive', () => new Promise((resolve) => { resolveQuota = resolve; }));
    await Promise.all([
      cache.loadDirectory('drive', '', async () => [entry('new.txt')], { force: true }),
      cache.loadQuota('drive', async () => quota(500), { force: true }),
    ]);
    resolveListing([entry('old.txt')]);
    resolveQuota(quota(250));
    await Promise.all([listing, capacity]);

    expect(cache.peekDirectory('drive', '')?.items).toEqual([entry('new.txt')]);
    expect(cache.peekQuota('drive')?.value).toEqual(quota(500));
  });

  it.each(['success', 'failure'])('keeps the forced request pending after the older request settles (%s)', async (outcome) => {
    const cache = createBrowserCache();
    let resolveOld!: (value: RemoteEntry[]) => void;
    let resolveNew!: (value: RemoteEntry[]) => void;
    let rejectNew!: (error: Error) => void;
    const old = cache.loadDirectory('drive', '', () => new Promise((resolve) => { resolveOld = resolve; }));
    const forced = cache.loadDirectory('drive', '', () => new Promise((resolve, reject) => {
      resolveNew = resolve;
      rejectNew = reject;
    }), { force: true });
    resolveOld([entry('old.txt')]);
    await old;
    expect(cache.peekDirectory('drive', '')).toBeUndefined();
    expect(cache.loadDirectory('drive', '', async () => [])).toBe(forced);

    if (outcome === 'failure') {
      rejectNew(new Error('Listing failed'));
      await expect(forced).rejects.toThrow('Listing failed');
      expect(cache.peekDirectory('drive', '')).toBeUndefined();
    } else {
      resolveNew([entry('new.txt')]);
      await forced;
      expect(cache.peekDirectory('drive', '')?.items).toEqual([entry('new.txt')]);
    }
  });

  it.each(['targeted', 'clear'])('does not cache pending directory or quota data after %s invalidation', async (mode) => {
    const cache = createBrowserCache();
    const listing = cache.loadDirectory('drive', 'docs/nested', async () => [entry('old.txt')]);
    const capacity = cache.loadQuota('drive', async () => quota(100));
    if (mode === 'clear') cache.clear();
    else {
      cache.invalidatePrefix('drive', 'docs');
      cache.invalidateQuota('drive');
    }
    await Promise.all([listing, capacity]);
    expect(cache.peekDirectory('drive', 'docs/nested')).toBeUndefined();
    expect(cache.peekQuota('drive')).toBeUndefined();
  });

  it('prevents an invalidated in-flight fetch from repopulating stale data', async () => {
    let resolveStale!: (items: RemoteEntry[]) => void;
    const cache = createBrowserCache();
    const inflight = cache.loadDirectory('drive', 'docs', () => new Promise((resolve) => { resolveStale = resolve; }));

    cache.invalidateDirectory('drive', 'docs');
    resolveStale([entry('docs/old.txt')]);
    await inflight;

    expect(cache.peekDirectory('drive', 'docs')).toBeUndefined();
  });

  it('invalidates nested subdirectories by prefix and evicts least-recently-used entries', async () => {
    const cache = createBrowserCache({ maxDirectories: 2 });
    await cache.loadDirectory('drive', 'a', async () => [entry('a/1')]);
    await cache.loadDirectory('drive', 'a/sub', async () => [entry('a/sub/2')]);
    expect(cache.peekDirectory('drive', 'a')?.fresh).toBe(true);
    await cache.loadDirectory('drive', 'b', async () => [entry('b/3')]);

    // 'a/sub' was least recently used and evicted when 'b' was inserted.
    expect(cache.peekDirectory('drive', 'a/sub')).toBeUndefined();
    expect(cache.peekDirectory('drive', 'a')).toBeDefined();
    expect(cache.peekDirectory('drive', 'b')).toBeDefined();

    cache.invalidatePrefix('drive', 'a');
    expect(cache.peekDirectory('drive', 'a')).toBeUndefined();
    expect(cache.peekDirectory('drive', 'b')).toBeDefined();
  });

  it('evicts by total entries and releases their weight on replacement, invalidation and clear', async () => {
    const cache = createBrowserCache({ maxEntries: 3 });
    const load = (path: string, names: string[], force = false) =>
      cache.loadDirectory('drive', path, async () => names.map(entry), { force });
    await load('a', ['one', 'two']);
    await load('b', ['one']);
    await load('a', ['one'], true);
    await load('c', ['one']);
    expect(cache.peekDirectory('drive', 'b')).toBeDefined();
    await load('d', ['one']);
    expect(cache.peekDirectory('drive', 'a')).toBeUndefined();
    expect(cache.peekDirectory('drive', 'b')).toBeDefined();

    cache.invalidateDirectory('drive', 'd');
    await load('e', ['one']);
    expect(cache.peekDirectory('drive', 'c')).toBeDefined();
    cache.clear();
    await load('f', ['one']);
    await load('g', ['one', 'two']);
    expect(cache.peekDirectory('drive', 'f')).toBeDefined();
  });

  it('evicts by estimated bytes including optional entry metadata', async () => {
    const cache = createBrowserCache({ maxBytes: 2048 });
    const listing = (id: string) => async () => [{ ...entry('file'), id: id.repeat(350) }];
    await cache.loadDirectory('drive', 'a', listing('a'));
    await cache.loadDirectory('drive', 'b', listing('b'));
    expect(cache.peekDirectory('drive', 'a')).toBeDefined();
    await cache.loadDirectory('drive', 'c', listing('c'));
    expect(cache.peekDirectory('drive', 'b')).toBeUndefined();
    expect(cache.peekDirectory('drive', 'a')).toBeDefined();
    expect(cache.peekDirectory('drive', 'c')).toBeDefined();
  });

  it.each([
    { options: { maxEntries: 1 }, oversized: [entry('a'), entry('b')] },
    { options: { maxBytes: 1024 }, oversized: [entry('a'.repeat(1024))] },
  ])('returns oversized listings without retaining them or evicting other directories', async ({ options, oversized }) => {
    const cache = createBrowserCache(options);
    await cache.loadDirectory('drive', 'small', async () => [entry('saved')]);
    await expect(cache.loadDirectory('drive', 'large', async () => oversized)).resolves.toEqual(oversized);
    expect(cache.peekDirectory('drive', 'large')).toBeUndefined();
    expect(cache.peekDirectory('drive', 'small')).toBeDefined();
    await cache.loadDirectory('drive', 'small', async () => oversized, { force: true });
    expect(cache.peekDirectory('drive', 'small')).toBeUndefined();
  });

  it('keeps scroll positions independently of listing refreshes and clears them with the session', () => {
    const cache = createBrowserCache();
    const key = directoryKey('drive', 'parent//./child/');
    expect(cache.restoreScroll(key)).toBe(0);
    cache.saveScroll(key, 530);
    cache.invalidatePrefix('drive', 'parent');
    expect(cache.restoreScroll(directoryKey('drive', 'parent/child'))).toBe(530);
    expect(cache.restoreScroll(key, 1500)).toBe(530);
    expect(cache.restoreScroll(directoryKey('other', 'parent/child'))).toBe(0);
    cache.clear();
    expect(cache.restoreScroll(key, 1500)).toBe(1500);
    expect(cache.restoreScroll(key)).toBe(0);
  });

  it('caches and invalidates remote quota independently and clears everything on reset', async () => {
    let clock = 500;
    const cache = createBrowserCache({ now: () => clock, quotaFreshMs: 30_000 });
    const fetchQuota = vi.fn(async () => quota(250));

    await expect(cache.loadQuota('drive', fetchQuota)).resolves.toEqual(quota(250));
    await expect(cache.loadQuota('drive', fetchQuota)).resolves.toEqual(quota(250));
    expect(fetchQuota).toHaveBeenCalledTimes(1);

    cache.clear();
    expect(cache.peekQuota('drive')).toBeUndefined();
  });

  it('computes parent paths for remote invalidation', () => {
    expect(parentRemotePath('')).toBe('');
    expect(parentRemotePath('top')).toBe('');
    expect(parentRemotePath('a/b/c')).toBe('a/b');
    expect(parentRemotePath('a//./b/')).toBe('a');
  });
});
