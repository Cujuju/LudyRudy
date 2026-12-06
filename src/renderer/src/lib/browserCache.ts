import { createSignal, onCleanup, untrack } from 'solid-js';
import type { DirectoryRef, RemoteEntry, RemoteQuota, RemoteRootFeatures } from '@shared/types';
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
  fetch: (target: Target, force: boolean, signal: AbortSignal) => Promise<Value>;
}

export function createBrowserRequest<Target, Value>(request: BrowserRequest<Target, Value>, active: () => boolean) {
  const [state, setState] = createSignal<RequestState<Value>>();
  let controller: AbortController | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    controller?.abort();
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

  async function loadTarget(target: Target, force: boolean, signal: AbortSignal): Promise<void> {
    const isCurrent = () => !signal.aborted && active();
    const key = request.key(target);
    try {
      if (showPreview(target, key, force)) return;
      const value = await request.fetch(target, force, signal);
      if (isCurrent()) setState({ key, value, loading: false, error: '' });
    } catch (cause) {
      if (isCurrent()) setState({ key, value: preview(key), loading: false, error: errorMessage(cause) });
    }
  }

  async function load(target: Target | false, force = false): Promise<void> {
    const previous = controller;
    controller = new AbortController();
    try {
      if (disposed || !active()) return;
      if (target === false) {
        setState(undefined);
        return;
      }
      return loadTarget(target, force, controller.signal);
    } finally {
      // A same-directory load must join the pending request before its previous waiter leaves.
      previous?.abort();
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

// Path-only keys are `remote\0path`; ID keys append `\0id`, so same-path folders with different IDs never collide.
export const directoryKey = (remote: string, path: string, id?: string) =>
  `${remote}\0${remotePath(path, true)}${id ? `\0${id}` : ''}`;

interface CacheBudget<T> {
  maxEntries: number;
  maxBytes: number;
  measure: (key: string, value: T) => CacheWeight;
}

type LoadOptions = { force?: boolean; signal?: AbortSignal };
type Fetcher<T> = (signal: AbortSignal) => Promise<T>;
type PendingRequest<T> = { promise: Promise<T>; controller: AbortController; waiters: number };

function createResourceCache<T>(now: () => number, freshMs: number, maxRecords = Infinity, budget?: CacheBudget<T>) {
  const records = new Map<string, CacheRecord<T>>();
  const pending = new Map<string, PendingRequest<T>>();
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

  function join(key: string, request: PendingRequest<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return request.promise;
    request.waiters++;
    const leave = () => {
      if (--request.waiters === 0) {
        if (pending.get(key) === request) pending.delete(key);
        request.controller.abort();
      }
    };
    signal.addEventListener('abort', leave, { once: true });
    return request.promise.finally(() => signal.removeEventListener('abort', leave));
  }

  function load(key: string, fetcher: Fetcher<T>, opts?: LoadOptions): Promise<T> {
    if (opts?.signal?.aborted) return Promise.reject(opts.signal.reason);
    if (!opts?.force) {
      const cached = peek(key);
      if (cached?.fresh) return Promise.resolve(cached.value);
      const inflight = pending.get(key);
      if (inflight) return join(key, inflight, opts?.signal);
    }
    const controller = new AbortController();
    const promise = fetcher(controller.signal).then((value) => {
      if (pending.get(key) === request) remember(key, value);
      return value;
    }).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
    const request = { promise, controller, waiters: 0 };
    pending.set(key, request);
    return join(key, request, opts?.signal);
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
  const remoteFeatures = createResourceCache<RemoteRootFeatures>(now, options.quotaFreshMs ?? QUOTA_FRESH_MS);
  const scrollPositions = new Map<string, number>();
  let prefetches = 0;

  function loadDirectory({ remote, path, id }: DirectoryRef, fetcher: Fetcher<RemoteEntry[]>, opts?: LoadOptions) {
    return directories.load(directoryKey(remote, path, id), fetcher, opts);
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
    peekDirectory({ remote, path, id }: DirectoryRef) {
      const record = directories.peek(directoryKey(remote, path, id));
      return record && { items: record.value, fresh: record.fresh };
    },
    loadDirectory,
    prefetchDirectory(directory: DirectoryRef, fetcher: Fetcher<RemoteEntry[]>): void {
      const key = directoryKey(directory.remote, directory.path, directory.id);
      if (prefetches >= MAX_CONCURRENT_PREFETCH || directories.hasPending(key) || directories.peek(key)?.fresh) return;
      prefetches++;
      const releaseSlot = () => { prefetches--; };
      // A foreground load can retry a failed prefetch.
      void loadDirectory(directory, fetcher).then(releaseSlot, releaseSlot);
    },
    invalidateDirectory(remote: string, path: string): void {
      const exact = directoryKey(remote, path);
      directories.invalidateMatching((key) => key === exact || key.startsWith(`${exact}\0`));
    },
    invalidatePrefix(remote: string, prefix: string): void {
      const exact = directoryKey(remote, prefix);
      const childPrefix = exact === `${remote}\0` ? exact : `${exact}/`;
      directories.invalidateMatching((key) => key === exact || key.startsWith(`${exact}\0`) || key.startsWith(childPrefix));
    },
    peekQuota: quotas.peek,
    loadQuota: quotas.load,
    invalidateQuota: quotas.invalidate,
    peekRemoteFeatures: remoteFeatures.peek,
    loadRemoteFeatures: remoteFeatures.load,
    invalidateRemoteFeatures: remoteFeatures.invalidate,
    clear(): void {
      directories.clear();
      quotas.clear();
      remoteFeatures.clear();
      scrollPositions.clear();
    },
  };
}

export type BrowserCache = ReturnType<typeof createBrowserCache>;
