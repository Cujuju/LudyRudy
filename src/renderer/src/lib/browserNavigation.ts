import { createSignal, untrack } from 'solid-js';
import type { DesktopApi } from '@shared/ipc';
import { parentRemotePath } from '@shared/remotePath';
import type { DaemonScope, DirectoryRef, EntryRef, RemoteEntry } from '@shared/types';
import { directoryKey, type BrowserCache, type BrowserView } from './browserCache';
import type { IndexedEntry } from './fileTypes';
import type { Edit } from '../pages/BrowserDialogs';

export const SCROLL_PERSIST_DEBOUNCE_MS = 250;

export type BrowserTarget = DirectoryRef & {
  filename?: string;
  trail?: readonly DirectoryRef[];
};

export interface BreadcrumbSegment extends DirectoryRef {
  name: string;
}

export type SavedBrowserView = BrowserView & { id?: string };

export interface PendingDelete {
  entry: RemoteEntry;
  ref: EntryRef;
  directory: DirectoryRef & { key: string };
}

type BrowserMutationApi = Pick<
  DesktopApi,
  'mkdir' | 'moveDirectory' | 'moveFile' | 'purge' | 'deleteFile' | 'uploadFiles'
>;

export interface BrowserMutationsOptions {
  directory: () => DirectoryRef;
  key: () => string;
  filtered: () => readonly IndexedEntry[];
  grid: () => boolean;
  scope: DaemonScope | null;
  sameSession: () => boolean;
  disposed: () => boolean;
  cache: BrowserCache;
  updatePreview: (target: DirectoryRef & { key: string }, update: (items: RemoteEntry[]) => RemoteEntry[]) => void;
  refresh: (withQuota?: boolean) => Promise<void>;
  focusFileRow: (index: number) => void;
  api?: BrowserMutationApi;
}

function pathSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function copyDirectoryRef({ remote, path, id }: DirectoryRef): DirectoryRef {
  return { remote, path, id };
}

export function browserBreadcrumbs(directory: DirectoryRef, trail?: readonly DirectoryRef[]): BreadcrumbSegment[] {
  const parts = pathSegments(directory.path);
  if (!directory.remote || !parts.length) return [];
  const prefixMatches = !!trail && trail.length >= parts.length - 1
    && parts.slice(0, -1).every((_part, index) => {
      const segment = trail[index];
      return segment?.remote === directory.remote
        && pathSegments(segment.path).join('/') === parts.slice(0, index + 1).join('/');
    });
  return parts.map((name, index) => {
    const path = parts.slice(0, index + 1).join('/');
    const id = index === parts.length - 1 ? directory.id : prefixMatches ? trail[index]?.id : undefined;
    return { name, remote: directory.remote, path, id };
  });
}

export function openDirectoryTarget(currentBreadcrumbs: readonly DirectoryRef[], next: DirectoryRef): BrowserTarget {
  const trail = browserBreadcrumbs(next, currentBreadcrumbs).map(copyDirectoryRef);
  return { remote: next.remote, path: next.path, id: next.id, trail: trail.length ? trail : undefined };
}

export function breadcrumbTarget(breadcrumbs: readonly DirectoryRef[], index: number): BrowserTarget | undefined {
  const segment = breadcrumbs[index];
  if (!segment) return undefined;
  const trail = breadcrumbs.slice(0, index + 1).map(copyDirectoryRef);
  return { remote: segment.remote, path: segment.path, id: segment.id, trail };
}

export function persistedBrowserView(view: SavedBrowserView): BrowserView {
  return { remote: view.remote, path: view.path, top: view.top };
}

export function savedViewportScroll(saved: SavedBrowserView | undefined, viewKey: string): number {
  return saved && directoryKey(saved.remote, saved.path, saved.id) === viewKey ? saved.top : 0;
}

export function createSavedViewport(options: {
  initialView: BrowserView | undefined;
  directory: () => DirectoryRef;
  write: (view: BrowserView) => void;
  debounceMs?: number;
}) {
  const debounceMs = options.debounceMs ?? SCROLL_PERSIST_DEBOUNCE_MS;
  let savedView: SavedBrowserView | undefined = options.initialView && persistedBrowserView(options.initialView);
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;

  function flush(): void {
    if (scrollTimer === undefined) return;
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    if (savedView) options.write(persistedBrowserView(savedView));
  }

  function persist(top: number): void {
    const dir = untrack(options.directory);
    if (savedView?.remote === dir.remote && savedView.path === dir.path
      && savedView.id === dir.id && savedView.top === top) return;
    savedView = { remote: dir.remote, path: dir.path, id: dir.id, top };
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(flush, debounceMs);
  }

  function syncLoaded(viewKey: string, restoreScroll: (key: string) => number): void {
    const dir = untrack(options.directory);
    if (savedView?.remote !== dir.remote || savedView.path !== dir.path || savedView.id !== dir.id) {
      persist(restoreScroll(viewKey));
      flush();
    }
  }

  function savedScroll(viewKey: string): number {
    return savedViewportScroll(savedView, viewKey);
  }

  return { savedScroll, persist, syncLoaded, flush };
}

export function createBrowserMutations(options: BrowserMutationsOptions) {
  const [edit, setEdit] = createSignal<Edit>();
  const [deleting, setDeleting] = createSignal<PendingDelete>();
  const api = () => options.api ?? window.api;
  const entryRef = (entry: RemoteEntry): EntryRef => ({ parent: untrack(options.directory), name: entry.name, id: entry.id });

  function newFolder(): void {
    if (!options.scope) return;
    const base = untrack(options.directory);
    const { remote: name, path: directoryPath } = base;
    setEdit({
      label: 'Create folder',
      initial: directoryPath ? `${directoryPath}/` : '',
      submit: async (target) => {
        await api().mkdir(options.scope!, base, target);
        if (!options.sameSession()) return;
        options.cache.invalidateDirectory(name, directoryPath);
        options.cache.invalidateDirectory(name, parentRemotePath(target));
        await options.refresh(false);
      },
    });
  }

  function rename(entry: RemoteEntry): void {
    if (!options.scope) return;
    const ref = entryRef(entry);
    const name = ref.parent.remote;
    const from = entry.path;
    setEdit({
      label: 'Rename or move',
      initial: from,
      entry,
      submit: async (target) => {
        if (from === target) return;
        try {
          if (entry.isDir) await api().moveDirectory(options.scope!, ref, target);
          else await api().moveFile(options.scope!, ref, target);
        } finally {
          if (options.sameSession()) {
            if (entry.isDir) {
              options.cache.invalidatePrefix(name, from);
              options.cache.invalidatePrefix(name, target);
            }
            options.cache.invalidateDirectory(name, parentRemotePath(from));
            options.cache.invalidateDirectory(name, parentRemotePath(target));
            await options.refresh(false);
          }
        }
      },
    });
  }

  function confirmDelete(entry: RemoteEntry): void {
    if (!options.scope) return;
    const parent = untrack(options.directory);
    if (!parent.remote) return;
    const ref: EntryRef = { parent, name: entry.name, id: entry.id };
    setDeleting({
      entry,
      ref,
      directory: { ...parent, key: directoryKey(parent.remote, parent.path, parent.id) },
    });
  }

  async function remove(pending: PendingDelete): Promise<void> {
    if (!options.scope) return;
    const { entry, ref, directory: targetDirectory } = pending;
    const { remote: name } = targetDirectory;
    const { path: target, isDir } = entry;
    // A refresh may replace entry objects; the backend ID still tells same-name duplicates apart.
    const matchesDeleted = (item: RemoteEntry) => item.path === target && item.isDir === isDir && item.id === entry.id;
    const sameView = () => !options.disposed() && untrack(options.key) === targetDirectory.key;
    const index = sameView() ? (() => {
      const rows = untrack(options.filtered);
      const exact = rows.findIndex(({ entry: row }) => row === entry);
      return exact >= 0 ? exact : rows.findIndex(({ entry: row }) => matchesDeleted(row));
    })() : -1;
    const invalidate = () => {
      if (isDir) options.cache.invalidatePrefix(name, target);
      options.cache.invalidateDirectory(name, parentRemotePath(target));
      options.cache.invalidateQuota(name);
    };
    try {
      await (isDir ? api().purge(options.scope, ref) : api().deleteFile(options.scope, ref));
    } catch (error) {
      // A failed or unconfirmed folder delete can leave part of the folder removed.
      if (options.sameSession()) {
        invalidate();
        if (sameView()) await options.refresh(false);
      }
      throw error;
    }
    if (!options.sameSession()) return;
    invalidate();
    if (sameView()) {
      options.updatePreview(targetDirectory, (items) => {
        const exact = items.indexOf(entry);
        const removeIndex = exact >= 0 ? exact : items.findIndex(matchesDeleted);
        return removeIndex < 0 ? items : items.toSpliced(removeIndex, 1);
      });
      await options.refresh(true);
    }
    if (options.disposed() || !options.sameSession()) return;
    setDeleting((current) => current === pending ? undefined : current);
    if (!untrack(options.grid) && sameView()) options.focusFileRow(Math.min(index, untrack(options.filtered).length - 1));
  }

  async function upload(): Promise<void> {
    if (!options.scope) return;
    const dir = untrack(options.directory);
    const { remote: name, path } = dir;
    const { uploaded, skipped, failure } = await api().uploadFiles(options.scope, dir);
    if (options.sameSession() && (uploaded.length || failure)) {
      options.cache.invalidateDirectory(name, path);
      options.cache.invalidateQuota(name);
      await options.refresh(true);
    }
    if (failure) throw new Error([
      `Stopped at ${failure.file}. ${failure.message}`,
      uploaded.length && `Uploaded ${uploaded.join(', ')}.`,
      skipped?.length && `Skipped ${skipped.join(', ')}.`,
    ].filter(Boolean).join(' '));
  }

  return { edit, setEdit, deleting, setDeleting, newFolder, rename, confirmDelete, remove, upload };
}
