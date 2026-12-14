import { describe, expect, it, vi } from 'vitest';
import type { DirectoryRef, RemoteEntry, RemoteQuota } from '@shared/types';
import { editedRemotePath, parentRemotePath, remotePath } from '@shared/remotePath';
import { browserLocation, createBrowserCache, directoryKey } from './browserCache';
import { entry, quota } from './browserCacheTestFixture';

const at = (path: string, id?: string): DirectoryRef => ({ remote: 'drive', path, id });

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

describe('browserCache', () => {
  it('preserves unchanged parent segments when a textarea normalizes carriage returns', () => {
    expect(editedRemotePath('a\n/b\n//./new', 'a\r\n/b\r/old', 'darwin')).toBe('a\r\n/b\r/new');
    expect(editedRemotePath('other/b\n/new', 'a\r\n/b\r/old', 'darwin')).toBe('other/b\n/new');
    expect(editedRemotePath('a\n/child', 'a\r\n/', 'darwin')).toBe('a\r\n/child');
  });
  it('invalidates canonical paths without treating literal backslashes as separators', async () => {
    const cache = createBrowserCache();
    const backslash = 'parent/with\\slash';
    await cache.loadDirectory(at(backslash), async () => []);
    await cache.loadDirectory(at('parent/with/slash'), async () => []);
    expect(cache.peekDirectory(at('parent//./with\\slash/'))).toBeDefined();
    cache.invalidatePrefix('drive', 'parent//./with\\slash/');
    expect(cache.peekDirectory(at(backslash))).toBeUndefined();
    expect(cache.peekDirectory(at('parent/with/slash'))).toBeDefined();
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

    await expect(cache.loadDirectory(at(''), fetchDir)).resolves.toEqual([entry('a.txt')]);
    expect(cache.peekDirectory(at(''))).toEqual({ items: [entry('a.txt')], fresh: true });
    await expect(cache.loadDirectory(at(''), fetchDir)).resolves.toEqual([entry('a.txt')]);
    expect(fetchDir).toHaveBeenCalledTimes(1);

    clock += 10_000;
    expect(cache.peekDirectory(at(''))).toEqual({ items: [entry('a.txt')], fresh: false });
    await cache.loadDirectory(at(''), fetchDir);
    expect(fetchDir).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent requests for the same directory', async () => {
    let resolveFetch!: (items: RemoteEntry[]) => void;
    const fetchDir = vi.fn(() => new Promise<RemoteEntry[]>((resolve) => { resolveFetch = resolve; }));
    const cache = createBrowserCache();

    const first = cache.loadDirectory(at('docs'), fetchDir);
    const second = cache.loadDirectory(at('docs'), fetchDir);
    expect(fetchDir).toHaveBeenCalledTimes(1);

    resolveFetch([entry('docs/spec.md')]);
    await expect(Promise.all([first, second])).resolves.toEqual([[entry('docs/spec.md')], [entry('docs/spec.md')]]);
  });

  it('skips fresh and pending directories without taking a prefetch slot', async () => {
    const cache = createBrowserCache();
    const fetchDir = vi.fn(async () => []);
    await cache.loadDirectory(at('fresh'), async () => []);
    const pending = cache.loadDirectory(at('pending'), async () => []);

    cache.prefetchDirectory(at('fresh'), fetchDir);
    cache.prefetchDirectory(at('pending'), fetchDir);
    expect(fetchDir).not.toHaveBeenCalled();

    cache.prefetchDirectory(at('uncached'), fetchDir);
    expect(fetchDir).toHaveBeenCalledOnce();
    await Promise.all([pending, cache.loadDirectory(at('uncached'), fetchDir)]);
  });

  it.each(['success', 'failure'])('drops prefetches when full and frees the slot after %s', async (outcome) => {
    const cache = createBrowserCache();
    const fetchFirst = vi.fn(async () => {
      if (outcome === 'failure') throw new Error('Prefetch failed');
      return [entry('first.txt')];
    });
    const fetchNext = vi.fn(async () => []);
    cache.prefetchDirectory(at('first'), fetchFirst);
    expect(fetchFirst).toHaveBeenCalledOnce();
    cache.prefetchDirectory(at('next'), fetchNext);
    expect(fetchNext).not.toHaveBeenCalled();

    await new Promise<void>((resolve) => { setTimeout(resolve); });
    expect(fetchNext).not.toHaveBeenCalled();
    cache.prefetchDirectory(at('next'), fetchNext);
    expect(fetchNext).toHaveBeenCalledOnce();
    await cache.loadDirectory(at('next'), fetchNext);
  });

  it('keeps a forced refresh result when superseded requests complete later', async () => {
    const cache = createBrowserCache();
    let resolveListing!: (value: RemoteEntry[]) => void;
    let resolveQuota!: (value: RemoteQuota) => void;

    const listing = cache.loadDirectory(at(''), () => new Promise((resolve) => { resolveListing = resolve; }));
    const capacity = cache.loadQuota('drive', () => new Promise((resolve) => { resolveQuota = resolve; }));
    await Promise.all([
      cache.loadDirectory(at(''), async () => [entry('new.txt')], { force: true }),
      cache.loadQuota('drive', async () => quota(500), { force: true }),
    ]);
    resolveListing([entry('old.txt')]);
    resolveQuota(quota(250));
    await Promise.all([listing, capacity]);

    expect(cache.peekDirectory(at(''))?.items).toEqual([entry('new.txt')]);
    expect(cache.peekQuota('drive')?.value).toEqual(quota(500));
  });

  it.each(['success', 'failure'])('keeps the forced request pending after the older request settles (%s)', async (outcome) => {
    const cache = createBrowserCache();
    let resolveOld!: (value: RemoteEntry[]) => void;
    let resolveNew!: (value: RemoteEntry[]) => void;
    let rejectNew!: (error: Error) => void;
    const old = cache.loadDirectory(at(''), () => new Promise((resolve) => { resolveOld = resolve; }));
    const forced = cache.loadDirectory(at(''), () => new Promise((resolve, reject) => {
      resolveNew = resolve;
      rejectNew = reject;
    }), { force: true });
    resolveOld([entry('old.txt')]);
    await old;
    expect(cache.peekDirectory(at(''))).toBeUndefined();
    expect(cache.loadDirectory(at(''), async () => [])).toBe(forced);

    if (outcome === 'failure') {
      rejectNew(new Error('Listing failed'));
      await expect(forced).rejects.toThrow('Listing failed');
      expect(cache.peekDirectory(at(''))).toBeUndefined();
    } else {
      resolveNew([entry('new.txt')]);
      await forced;
      expect(cache.peekDirectory(at(''))?.items).toEqual([entry('new.txt')]);
    }
  });

  it.each(['targeted', 'clear'])('does not cache pending directory or quota data after %s invalidation', async (mode) => {
    const cache = createBrowserCache();
    const listing = cache.loadDirectory(at('docs/nested'), async () => [entry('old.txt')]);
    const capacity = cache.loadQuota('drive', async () => quota(100));
    if (mode === 'clear') cache.clear();
    else {
      cache.invalidatePrefix('drive', 'docs');
      cache.invalidateQuota('drive');
    }
    await Promise.all([listing, capacity]);
    expect(cache.peekDirectory(at('docs/nested'))).toBeUndefined();
    expect(cache.peekQuota('drive')).toBeUndefined();
  });

  it('prevents an invalidated in-flight fetch from repopulating stale data', async () => {
    let resolveStale!: (items: RemoteEntry[]) => void;
    const cache = createBrowserCache();
    const inflight = cache.loadDirectory(at('docs'), () => new Promise((resolve) => { resolveStale = resolve; }));

    cache.invalidateDirectory('drive', 'docs');
    resolveStale([entry('docs/old.txt')]);
    await inflight;

    expect(cache.peekDirectory(at('docs'))).toBeUndefined();
  });

  it('invalidates nested subdirectories by prefix and evicts least-recently-used entries', async () => {
    const cache = createBrowserCache({ maxDirectories: 2 });
    await cache.loadDirectory(at('a'), async () => [entry('a/1')]);
    await cache.loadDirectory(at('a/sub'), async () => [entry('a/sub/2')]);
    expect(cache.peekDirectory(at('a'))?.fresh).toBe(true);
    await cache.loadDirectory(at('b'), async () => [entry('b/3')]);

    // 'a/sub' was least recently used and evicted when 'b' was inserted.
    expect(cache.peekDirectory(at('a/sub'))).toBeUndefined();
    expect(cache.peekDirectory(at('a'))).toBeDefined();
    expect(cache.peekDirectory(at('b'))).toBeDefined();

    cache.invalidatePrefix('drive', 'a');
    expect(cache.peekDirectory(at('a'))).toBeUndefined();
    expect(cache.peekDirectory(at('b'))).toBeDefined();
  });

  it('evicts by total entries and releases their weight on replacement, invalidation and clear', async () => {
    const cache = createBrowserCache({ maxEntries: 3 });
    const load = (path: string, names: string[], force = false) =>
      cache.loadDirectory(at(path), async () => names.map(entry), { force });
    await load('a', ['one', 'two']);
    await load('b', ['one']);
    await load('a', ['one'], true);
    await load('c', ['one']);
    expect(cache.peekDirectory(at('b'))).toBeDefined();
    await load('d', ['one']);
    expect(cache.peekDirectory(at('a'))).toBeUndefined();
    expect(cache.peekDirectory(at('b'))).toBeDefined();

    cache.invalidateDirectory('drive', 'd');
    await load('e', ['one']);
    expect(cache.peekDirectory(at('c'))).toBeDefined();
    cache.clear();
    await load('f', ['one']);
    await load('g', ['one', 'two']);
    expect(cache.peekDirectory(at('f'))).toBeDefined();
  });

  it('evicts by estimated bytes including optional entry metadata', async () => {
    const cache = createBrowserCache({ maxBytes: 2048 });
    const listing = (id: string) => async () => [{ ...entry('file'), id: id.repeat(350) }];
    await cache.loadDirectory(at('a'), listing('a'));
    await cache.loadDirectory(at('b'), listing('b'));
    expect(cache.peekDirectory(at('a'))).toBeDefined();
    await cache.loadDirectory(at('c'), listing('c'));
    expect(cache.peekDirectory(at('b'))).toBeUndefined();
    expect(cache.peekDirectory(at('a'))).toBeDefined();
    expect(cache.peekDirectory(at('c'))).toBeDefined();
  });

  it.each([
    { options: { maxEntries: 1 }, oversized: [entry('a'), entry('b')] },
    { options: { maxBytes: 1024 }, oversized: [entry('a'.repeat(1024))] },
  ])('returns oversized listings without retaining them or evicting other directories', async ({ options, oversized }) => {
    const cache = createBrowserCache(options);
    await cache.loadDirectory(at('small'), async () => [entry('saved')]);
    await expect(cache.loadDirectory(at('large'), async () => oversized)).resolves.toEqual(oversized);
    expect(cache.peekDirectory(at('large'))).toBeUndefined();
    expect(cache.peekDirectory(at('small'))).toBeDefined();
    await cache.loadDirectory(at('small'), async () => oversized, { force: true });
    expect(cache.peekDirectory(at('small'))).toBeUndefined();
  });

  it('keeps same-path folders with different IDs apart and invalidates them together', async () => {
    const cache = createBrowserCache();
    const [a, b, bare] = [at('dup', 'a'), at('dup', 'b'), at('dup')];
    expect(directoryKey('drive', 'dup', 'a')).not.toBe(directoryKey('drive', 'dup', 'b'));
    expect(directoryKey('drive', 'dup', 'a')).not.toBe(directoryKey('drive', 'dup'));
    await cache.loadDirectory(a, async () => [entry('from-a')]);
    expect(cache.peekDirectory(b)).toBeUndefined();
    expect(cache.peekDirectory(bare)).toBeUndefined();

    const fetchB = vi.fn(async () => [entry('from-b')]);
    const pendingB = cache.loadDirectory(b, fetchB);
    const fetchA = vi.fn(async () => []);
    await cache.loadDirectory(a, fetchA);
    expect(fetchA).not.toHaveBeenCalled();
    await pendingB;
    expect(cache.peekDirectory(a)?.items).toEqual([entry('from-a')]);
    expect(cache.peekDirectory(b)?.items).toEqual([entry('from-b')]);

    const fetchPrefetch = vi.fn(async () => []);
    cache.prefetchDirectory(at('dup', 'c'), fetchPrefetch);
    expect(fetchPrefetch).toHaveBeenCalledOnce();
    await new Promise<void>((resolve) => { setTimeout(resolve); });

    for (const invalidate of [() => cache.invalidateDirectory('drive', 'dup'), () => cache.invalidatePrefix('drive', 'dup')]) {
      await Promise.all([a, b, bare].map((ref) => cache.loadDirectory(ref, async () => [entry('x')])));
      const stale = cache.loadDirectory(at('dup', 'p'), async () => [entry('stale')], { force: true });
      invalidate();
      await stale;
      for (const ref of [a, b, bare, at('dup', 'p')]) expect(cache.peekDirectory(ref)).toBeUndefined();
    }
  });

  it('evicts nested ID-keyed children on prefix invalidation while keeping sibling prefixes with IDs', async () => {
    const cache = createBrowserCache();
    const docs = at('docs', 'id-docs');
    const nested = at('docs/sub', 'id-sub');
    const deep = at('docs/sub/deep', 'id-deep');
    const sibling = at('docs2', 'id-docs2');
    const siblingChild = at('docs2/sub', 'id-docs2-sub');
    await Promise.all([docs, nested, deep, sibling, siblingChild].map((ref) => cache.loadDirectory(ref, async () => [entry(ref.path)])));

    cache.invalidatePrefix('drive', 'docs');

    expect(cache.peekDirectory(docs)).toBeUndefined();
    expect(cache.peekDirectory(nested)).toBeUndefined();
    expect(cache.peekDirectory(deep)).toBeUndefined();
    expect(cache.peekDirectory(sibling)?.items).toEqual([entry('docs2')]);
    expect(cache.peekDirectory(siblingChild)?.items).toEqual([entry('docs2/sub')]);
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

  it('caches remote root features with quota freshness and clears them on reset', async () => {
    let clock = 0;
    const quotaFreshMs = 30_000;
    const cache = createBrowserCache({ now: () => clock, quotaFreshMs });
    const features = { bucketBased: true, bucketBasedRootOk: false, requiresBucket: true };
    const fetchFeatures = vi.fn(async () => features);

    await expect(cache.loadRemoteFeatures('s3', fetchFeatures)).resolves.toEqual(features);
    await expect(cache.loadRemoteFeatures('s3', fetchFeatures)).resolves.toEqual(features);
    expect(fetchFeatures).toHaveBeenCalledTimes(1);
    expect(cache.peekRemoteFeatures('s3')).toEqual({ value: features, fresh: true });

    clock += quotaFreshMs;
    expect(cache.peekRemoteFeatures('s3')).toEqual({ value: features, fresh: false });
    cache.clear();
    expect(cache.peekRemoteFeatures('s3')).toBeUndefined();

    await expect(cache.loadRemoteFeatures('s3', fetchFeatures)).resolves.toEqual(features);
    cache.invalidateRemoteFeatures('s3');
    expect(cache.peekRemoteFeatures('s3')).toBeUndefined();
  });

  it('computes parent paths for remote invalidation', () => {
    expect(parentRemotePath('')).toBe('');
    expect(parentRemotePath('top')).toBe('');
    expect(parentRemotePath('a/b/c')).toBe('a/b');
    expect(parentRemotePath('a//./b/')).toBe('a');
  });
});
