import { createSignal, onCleanup, untrack } from 'solid-js';
import type { RemoteEntry, RemoteQuota } from '@shared/types';
import { remotePath } from '@shared/remotePath';
import { errorMessage } from './actions';

export const DIRECTORY_FRESH_MS = 60_000;
export const QUOTA_FRESH_MS = 5 * 60_000;
export const MAX_CACHED_DIRECTORIES = 200;
export const MAX_CACHED_ENTRIES = 20_000;
export const MAX_CACHED_BYTES = 8 * 1024 * 1024;
export const MAX_CONCURRENT_PREFETCH = 1;
export const HOVER_PREFETCH_DELAY_MS = 180;
export const BROWSER_VIEW_KEY = 'browser.viewport';
const MAX_SCROLL_POSITIONS = 200;
const ENTRY_OVERHEAD_BYTES = 128;
const UTF16_CODE_UNIT_BYTES = 2;

export type BrowserView = { remote: string; path: string; top: number };

export function isBrowserView(value: unknown): value is BrowserView {
  if (!value || typeof value !== 'object' || !('remote' in value) || typeof value.remote !== 'string' ||
    !value.remote || value.remote.includes('\0') || !('path' in value) || typeof value.path !== 'string' ||
    !('top' in value) || typeof value.top !== 'number' || !Number.isFinite(value.top) || value.top < 0) return false;
  try {
    return remotePath(value.path, true) === value.path;
  } catch {
    return false;
  }
}

export function browserLocation(
  target: { remote: string; path: string } | undefined,
  remotes: readonly { name: string }[],
): { remote: string; path: string } | undefined {
  const remote = target && remotes.some(({ name }) => name === target.remote) ? target.remote : remotes[0]?.name;
  if (remote === undefined) return undefined;
  return { remote, path: remote === target?.remote ? target.path : '' };
}

interface CacheWeight {
  entries: number;
  bytes: number;
}

interface CacheRecord<T> {
  value: T;
  fetchedAt: number;
  weight?: CacheWeight;
}

interface RequestState<T> {
  key: string;
  value: T | undefined;
  loading: boolean;
  error: string;
}

interface BrowserRequest<Target, Value> {
  key: (target: Target) => string;
  peek: (target: Target) => { value: Value; fresh: boolean } | undefined;
  fetch: (target: Target, force: boolean) => Promise<Value>;
}

export function createBrowserRequest<Target, Value>(request: BrowserRequest<Target, Value>, active: () => boolean) {
  const [state, setState] = createSignal<RequestState<Value>>();
  let revision = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    setState(undefined);
  });

  function preview(key: string): Value | undefined {
    const current = untrack(state);
    return current?.key === key ? current.value : undefined;
  }

  function showPreview(target: Target, key: string, force: boolean): boolean {
    const cached = force ? undefined : request.peek(target);
    const fresh = cached?.fresh ?? false;
    setState({ key, value: cached ? cached.value : preview(key), loading: !fresh, error: '' });
    return fresh;
  }

  async function load(target: Target | false, force = false): Promise<void> {
    if (disposed || !active()) return;
    const currentRevision = ++revision;
    const isCurrent = () => !disposed && currentRevision === revision && active();
    if (target === false) {
      setState(undefined);
      return;
    }
    const key = request.key(target);
    try {
      if (showPreview(target, key, force)) return;
      const value = await request.fetch(target, force);
      if (isCurrent()) setState({ key, value, loading: false, error: '' });
    } catch (cause) {
      if (isCurrent()) setState({ key, value: preview(key), loading: false, error: errorMessage(cause) });
    }
  }

  function current(target: Target | false) {
    const value = state();
    return target !== false && value?.key === request.key(target) ? value : undefined;
  }

  function updatePreview(target: Target, update: (value: Value) => Value): void {
    if (disposed || !active()) return;
    const shown = untrack(() => current(target));
    if (shown?.value !== undefined) setState({ ...shown, value: update(shown.value) });
  }

  return { load, current, updatePreview };
}

export interface BrowserCacheOptions {
  now?: () => number;
  directoryFreshMs?: number;
  quotaFreshMs?: number;
  maxDirectories?: number;
  maxEntries?: number;
  maxBytes?: number;
}

export const directoryKey = (remote: string, path: string) => `${remote}\0${remotePath(path, true)}`;

interface CacheBudget<T> {
  maxEntries: number;
  maxBytes: number;
  measure: (key: string, value: T) => CacheWeight;
}

function createResourceCache<T>(now: () => number, freshMs: number, maxRecords = Infinity, budget?: CacheBudget<T>) {
  const records = new Map<string, CacheRecord<T>>();
  const pending = new Map<string, Promise<T>>();
  let entries = 0;
  let bytes = 0;

  function forget(key: string): void {
    const weight = records.get(key)?.weight;
    if (weight) {
      entries -= weight.entries;
      bytes -= weight.bytes;
    }
    records.delete(key);
  }

  function remember(key: string, value: T): void {
    forget(key);
    const weight = budget?.measure(key, value);
    if (weight && budget && (weight.entries > budget.maxEntries || weight.bytes > budget.maxBytes)) return;
    records.set(key, { value, weight, fetchedAt: now() });
    entries += weight?.entries ?? 0;
    bytes += weight?.bytes ?? 0;
    while (records.size > maxRecords || (budget && (entries > budget.maxEntries || bytes > budget.maxBytes))) {
      const oldest = records.keys().next().value;
      if (oldest === undefined) break;
      forget(oldest);
    }
  }

  function peek(key: string) {
    const record = records.get(key);
    if (!record) return undefined;
    records.delete(key);
    records.set(key, record);
    return { value: record.value, fresh: now() - record.fetchedAt < freshMs };
  }

  function load(key: string, fetcher: () => Promise<T>, opts?: { force?: boolean }): Promise<T> {
    if (!opts?.force) {
      const cached = peek(key);
      if (cached?.fresh) return Promise.resolve(cached.value);
      const inflight = pending.get(key);
      if (inflight) return inflight;
    }
    const request = fetcher().then((value) => {
      if (pending.get(key) === request) remember(key, value);
      return value;
    }).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
    pending.set(key, request);
    return request;
  }

  function invalidate(key: string): void {
    forget(key);
    pending.delete(key);
  }

  return {
    peek, load, invalidate,
    hasPending: (key: string) => pending.has(key),
    invalidateMatching(matches: (key: string) => boolean): void {
      for (const key of [...records.keys(), ...pending.keys()]) {
        if (matches(key)) invalidate(key);
      }
    },
    clear(): void {
      records.clear();
      pending.clear();
      entries = 0;
      bytes = 0;
    },
  };
}

function directoryWeight(key: string, listing: RemoteEntry[]): CacheWeight {
  let codeUnits = key.length;
  for (const entry of listing) {
    codeUnits += entry.path.length + entry.name.length + entry.mimeType.length + entry.modTime.length
      + (entry.id?.length ?? 0) + (entry.tier?.length ?? 0) + (entry.encrypted?.length ?? 0);
  }
  return { entries: listing.length, bytes: listing.length * ENTRY_OVERHEAD_BYTES + codeUnits * UTF16_CODE_UNIT_BYTES };
}

export function createBrowserCache(options: BrowserCacheOptions = {}) {
  const now = options.now ?? Date.now;
  const directories = createResourceCache<RemoteEntry[]>(now, options.directoryFreshMs ?? DIRECTORY_FRESH_MS,
    options.maxDirectories ?? MAX_CACHED_DIRECTORIES, {
      maxEntries: options.maxEntries ?? MAX_CACHED_ENTRIES,
      maxBytes: options.maxBytes ?? MAX_CACHED_BYTES,
      measure: directoryWeight,
    });
  const quotas = createResourceCache<RemoteQuota>(now, options.quotaFreshMs ?? QUOTA_FRESH_MS);
  const scrollPositions = new Map<string, number>();
  let prefetches = 0;

  function loadDirectory(remote: string, path: string, fetcher: () => Promise<RemoteEntry[]>, opts?: { force?: boolean }) {
    return directories.load(directoryKey(remote, path), fetcher, opts);
  }

  function saveScroll(key: string, top: number): void {
    scrollPositions.delete(key);
    if (top > 0) scrollPositions.set(key, top);
    if (scrollPositions.size > MAX_SCROLL_POSITIONS) {
      const oldest = scrollPositions.keys().next().value;
      if (oldest !== undefined) scrollPositions.delete(oldest);
    }
  }

  return {
    saveScroll,
    restoreScroll(key: string, fallbackTop = 0): number {
      const top = scrollPositions.get(key);
      if (top === undefined) return fallbackTop;
      saveScroll(key, top);
      return top;
    },
    peekDirectory(remote: string, path: string) {
      const record = directories.peek(directoryKey(remote, path));
      return record && { items: record.value, fresh: record.fresh };
    },
    loadDirectory,
    prefetchDirectory(remote: string, path: string, fetcher: () => Promise<RemoteEntry[]>): void {
      const key = directoryKey(remote, path);
      if (prefetches >= MAX_CONCURRENT_PREFETCH || directories.hasPending(key) || directories.peek(key)?.fresh) return;
      prefetches++;
      const releaseSlot = () => { prefetches--; };
      // A foreground load can retry a failed prefetch.
      void loadDirectory(remote, path, fetcher).then(releaseSlot, releaseSlot);
    },
    invalidateDirectory(remote: string, path: string): void {
      directories.invalidate(directoryKey(remote, path));
    },
    invalidatePrefix(remote: string, prefix: string): void {
      const exact = directoryKey(remote, prefix);
      const childPrefix = exact === `${remote}\0` ? exact : `${exact}/`;
      directories.invalidateMatching((key) => key === exact || key.startsWith(childPrefix));
    },
    peekQuota: quotas.peek,
    loadQuota: quotas.load,
    invalidateQuota: quotas.invalidate,
    clear(): void {
      directories.clear();
      quotas.clear();
      scrollPositions.clear();
    },
  };
}

export type BrowserCache = ReturnType<typeof createBrowserCache>;
