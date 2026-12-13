import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from 'solid-js';
import { BrowserDetails, FileGrid, FolderShelf, GRID_PAGE_SIZE } from './BrowserDetails';
import { BrowserEntryCells, ColumnPicker } from './BrowserTableControls';
import { ChevronRight, FolderPlus, Grid2X2, List, RefreshCw, Upload } from 'lucide-solid';
import type { DirectoryRef, EntryRef, RemoteEntry } from '@shared/types';
import { parentRemotePath } from '@shared/remotePath';
import { DriveClientTip } from '../components/DriveClientTip';
import { ProviderIcon } from '../components/ProviderIcon';
import { Quota } from '../components/Quota';
import { Empty, Feedback, PageHeader, SearchField, Select } from '../components/ui';
import { useAction } from '../lib/actions';
import { browseDirectory } from '../lib/browse';
import {
  BROWSER_VIEW_KEY, HOVER_PREFETCH_DELAY_MS, browserLocation, createBrowserRequest, directoryKey, isBrowserView, type BrowserView,
} from '../lib/browserCache';
import {
  BROWSER_COLUMNS, DEFAULT_BROWSER_COLUMNS, indexEntries, isBrowserColumnList, nextSort, sortIndexedEntries,
  type BrowserColumnKey, type IndexedEntry, type SortKey, type SortState,
} from '../lib/fileTypes';
import { readView, writeView } from '../lib/persisted';
import type { PageProps } from '../store';
import { DeleteDialog, PathDialog, type Edit } from './BrowserDialogs';
import { FileTable } from './BrowserFileTable';

const SCROLL_PERSIST_DEBOUNCE_MS = 250;

export function Browser(props: PageProps) {
  return <Show when={props.store.browserSession()} keyed><BrowserSession {...props} /></Show>;
}

function BrowserSession(props: PageProps) {
  const initialView = readView<BrowserView | undefined>(BROWSER_VIEW_KEY, undefined, isBrowserView);
  const [filter, setFilter] = createSignal(untrack(() => props.store.browserTarget()?.filename) ?? '');
  const [sort, setSort] = createSignal<SortState>({ key: 'name', direction: 'asc' });
  const [columns, setColumns] = createSignal<BrowserColumnKey[]>(
    readView('browser.columns', [...DEFAULT_BROWSER_COLUMNS], isBrowserColumnList),
  );
  const [edit, setEdit] = createSignal<Edit>();
  const [deleting, setDeleting] = createSignal<RemoteEntry>();
  const action = useAction();
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const connected = createMemo(() => props.store.snapshot()?.daemon.state === 'running');
  const nativeTransfers = () => props.store.snapshot()?.daemon.mode === 'managed';
  const target = (): DirectoryRef | undefined => props.store.browserTarget() ?? initialView;
  const location = createMemo(() => browserLocation(target(), remotes()));
  const selection = createMemo(() => location()?.remote ?? '');
  const path = createMemo(() => location()?.path ?? '');
  const remote = () => remotes().find(({ name }) => name === selection());
  // A crypt remote over a shared-client Drive remote hits the same quota.
  const sharedClient = () => {
    const current = remote();
    return !!current && (current.usesSharedClient
      || (current.isCrypt && remotes().some(({ name, usesSharedClient }) => name === current.targetRemote && usesSharedClient)));
  };
  const directory = createMemo<DirectoryRef>(() => {
    const view = target();
    return { remote: selection(), path: path(), id: view?.remote === selection() && view.path === path() ? view.id : undefined };
  });
  const key = createMemo(() => directoryKey(selection(), path(), directory().id));
  const entryRef = (entry: RemoteEntry): EntryRef => ({ parent: directory(), name: entry.name, id: entry.id });
  const request = createMemo(() => connected() && selection() ? { ...directory(), key: key() } : false);
  const cache = untrack(() => props.store.browserCache);
  let savedView = initialView;
  let scrollTimer: number | undefined;
  let prefetchTimer: number | undefined;
  let focusFileRow: ((index: number) => void) | undefined;
  const session = untrack(() => props.store.browserSession());
  const scope = untrack(() => props.store.daemonScope());
  const sameSession = () => untrack(() => props.store.browserSession()) === session;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    cancelPrefetch();
    flushScroll();
  });
  const listing = createBrowserRequest({
    key: (target: DirectoryRef & { key: string }) => target.key,
    peek: ({ remote, path, id }) => {
      const cached = cache.peekDirectory({ remote, path, id });
      return cached && { value: cached.items, fresh: cached.fresh };
    },
    fetch: ({ remote, path, id }, force, signal) => {
      const dir = { remote, path, id };
      return cache.loadDirectory(dir, (signal) => browseDirectory(dir, signal), { force, signal });
    },
  }, sameSession);
  const quota = createBrowserRequest({
    key: (name: string) => name,
    peek: cache.peekQuota,
    fetch: (name, force) => cache.loadQuota(name, () => window.api.quota(name), { force }),
  }, sameSession);

  const quotaSource = createMemo(() => connected() && selection() || false);
  createEffect(() => { void listing.load(request()); });

  const currentQuota = () => quota.current(quotaSource());
  const current = () => listing.current(request());
  const listingLoading = () => current()?.loading ?? false;
  const quotaReady = createMemo<string | false>((ready) => {
    const name = quotaSource();
    if (!name) return false;
    return ready === name || current()?.loading === false || untrack(() => cache.peekQuota(name)) ? name : false;
  }, false);
  createEffect(() => { void quota.load(quotaReady()); });

  const items = createMemo(() => current()?.value);
  const indexed = createMemo(() => indexEntries(items() ?? []));
  const matches = createMemo(() => {
    const query = filter().toLowerCase();
    return query ? indexed().filter(({ searchName }) => searchName.includes(query)) : indexed();
  });
  const filtered = createMemo(() => sortIndexedEntries(matches(), sort()));
  const [grid, setGrid] = createSignal(false);
  const [inspected, inspect] = createSignal<IndexedEntry>();
  const [gridPage, setGridPage] = createSignal(0);
  const defaultRow = createMemo(() => filtered().find((row) => !row.entry.isDir) ?? filtered()[0]);
  const selected = () => inspected() ?? (grid() ? filtered()[gridPage() * GRID_PAGE_SIZE] : defaultRow());
  createEffect(on([key, filter, filtered], ([directory, query, entries], previous) => {
    const sameView = previous && directory === previous[0] && query === previous[1];
    const before = sameView && inspected()?.entry;
    const index = before ? entries.findIndex(({ entry }) => entry.isDir === before.isDir &&
      (before.id ? entry.id === before.id : !entry.id && entry.path === before.path)) : -1;
    inspect(entries[index]);
    const last = Math.max(0, Math.ceil(entries.length / GRID_PAGE_SIZE) - 1);
    setGridPage(index >= 0 ? Math.floor(index / GRID_PAGE_SIZE) : sameView ? Math.min(gridPage(), last) : 0);
  }));

  let details: HTMLElement | undefined;
  const focusDetails = (row: IndexedEntry) => {
    inspect(row);
    details?.focus();
  };
  const open = (row: IndexedEntry) => go(selection(), row.entry.path, row.entry.id);
  const actions = (row: IndexedEntry) => ({
    get nativeTransfers() { return nativeTransfers(); },
    get pending() { return action.pending(); },
    writable: !!scope,
    download: () => void action.run(() => untrack(() => window.api.downloadFile(scope!, entryRef(row.entry), row.entry.name))),
    rename: () => rename(row.entry),
    remove: () => setDeleting(row.entry),
  });
  const activeColumns = createMemo(() => BROWSER_COLUMNS.filter((col) => columns().includes(col.key)));
  const toggleSort = (key: SortKey) => setSort((prev) => nextSort(prev, key));
  const toggleColumn = (key: BrowserColumnKey) => {
    const next = columns().includes(key) ? columns().filter((k) => k !== key) : [...columns(), key];
    setColumns(next);
    writeView('browser.columns', next);
    if (!next.includes(key) && sort().key === key) setSort({ key: 'name', direction: 'asc' });
  };
  const resetColumns = () => {
    const next = [...DEFAULT_BROWSER_COLUMNS];
    setColumns(next);
    writeView('browser.columns', next);
    if (sort().key !== 'name' && !next.includes(sort().key as BrowserColumnKey)) setSort({ key: 'name', direction: 'asc' });
  };
  const parts = createMemo(() => path().split('/').filter(Boolean));
  const savedScroll = (viewKey: string) =>
    savedView && directoryKey(savedView.remote, savedView.path, untrack(directory).id) === viewKey ? savedView.top : 0;
  function flushScroll(): void {
    if (scrollTimer === undefined) return;
    window.clearTimeout(scrollTimer);
    scrollTimer = undefined;
    writeView(BROWSER_VIEW_KEY, savedView);
  }
  const persistScroll = (top: number) => {
    const remote = selection();
    const directory = path();
    if (savedView?.remote === remote && savedView.path === directory && savedView.top === top) return;
    savedView = { remote, path: directory, top };
    window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(flushScroll, SCROLL_PERSIST_DEBOUNCE_MS);
  };

  createEffect(on([key, items], ([viewKey, entries]) => {
    if (entries && (savedView?.remote !== selection() || savedView.path !== path())) {
      persistScroll(cache.restoreScroll(viewKey));
      flushScroll();
    }
  }));

  function cancelPrefetch(): void {
    window.clearTimeout(prefetchTimer);
    prefetchTimer = undefined;
  }

  function schedulePrefetch(entry: RemoteEntry): void {
    cancelPrefetch();
    const dir = { remote: selection(), path: entry.path, id: entry.id };
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = undefined;
      if (!listingLoading() && sameSession()) {
        cache.prefetchDirectory(dir, (signal) => browseDirectory(dir, signal));
      }
    }, HOVER_PREFETCH_DELAY_MS);
  }

  const go = (name: string, next: string, id?: string) => {
    action.clear();
    batch(() => {
      setFilter('');
      props.store.setBrowserTarget({ remote: name, path: next, id });
    });
  };
  const refresh = async (withQuota = true) => {
    if (disposed || !sameSession()) return;
    const target = untrack(request);
    if (!target) return;
    if (withQuota) void quota.load(target.remote, true);
    await listing.load(target, true);
  };

  function newFolder() {
    const base = directory();
    const { remote: name, path: directoryPath } = base;
    setEdit({ label: 'Create folder', initial: directoryPath ? directoryPath + '/' : '', submit: async (target) => {
      await window.api.mkdir(scope!, base, target);
      if (!sameSession()) return;
      cache.invalidateDirectory(name, directoryPath);
      cache.invalidateDirectory(name, parentRemotePath(target));
      await refresh(false);
    } });
  }

  function rename(entry: RemoteEntry) {
    const ref = entryRef(entry);
    const name = ref.parent.remote;
    const from = entry.path;
    setEdit({ label: 'Rename or move', initial: from, entry, submit: async (target) => {
      if (from === target) return;
      try {
        if (entry.isDir) await window.api.moveDirectory(scope!, ref, target);
        else await window.api.moveFile(scope!, ref, target);
      } finally {
        if (sameSession()) {
          if (entry.isDir) {
            cache.invalidatePrefix(name, from);
            cache.invalidatePrefix(name, target);
          }
          cache.invalidateDirectory(name, parentRemotePath(from));
          cache.invalidateDirectory(name, parentRemotePath(target));
          await refresh(false);
        }
      }
    } });
  }

  async function remove(entry: RemoteEntry) {
    const directory = request();
    if (!directory) return;
    const { remote: name } = directory;
    const { path: target, isDir } = entry;
    // A refresh may replace entry objects; the backend ID still tells same-name duplicates apart.
    const matchesDeleted = (item: RemoteEntry) => item.path === target && item.isDir === isDir && item.id === entry.id;
    const exactIndex = filtered().findIndex(({ entry: row }) => row === entry);
    const index = exactIndex >= 0 ? exactIndex : filtered().findIndex(({ entry: row }) => matchesDeleted(row));
    const ref = entryRef(entry);
    const invalidate = () => {
      if (entry.isDir) cache.invalidatePrefix(name, target);
      cache.invalidateDirectory(name, parentRemotePath(target));
      cache.invalidateQuota(name);
    };
    try {
      await (isDir ? window.api.purge(scope!, ref) : window.api.deleteFile(scope!, ref));
    } catch (error) {
      // A failed or unconfirmed folder delete can leave part of the folder removed.
      if (sameSession()) {
        invalidate();
        if (!disposed && key() === directory.key) await refresh(false);
      }
      throw error;
    }
    if (!sameSession()) return;
    invalidate();
    if (!disposed && key() === directory.key) {
      listing.updatePreview(directory, (items) => {
        const exact = items.indexOf(entry);
        const removeIndex = exact >= 0 ? exact : items.findIndex(matchesDeleted);
        return removeIndex < 0 ? items : items.toSpliced(removeIndex, 1);
      });
      await refresh(true);
    }
    if (disposed || !sameSession()) return;
    setDeleting(undefined);
    if (!grid() && key() === directory.key) focusFileRow?.(Math.min(index, filtered().length - 1));
  }

  return (
    <>
      <div class="workspace browser-workspace">
        <section class="file-panel">
          <PageHeader title="Browser">
            <Show when={connected() && selection()}>
              <div class="actions">
                <button type="button" class="button" disabled={!scope} onClick={newFolder}><FolderPlus size={15} /> New folder</button>
                <button type="button" class="button primary" disabled={!scope || !nativeTransfers() || action.pending()}
                  title={nativeTransfers() ? undefined : 'File uploads require the managed daemon.'} onClick={() => void action.run(async () => {
                    const dir = untrack(directory);
                    const { remote: name, path } = dir;
                    const { uploaded, skipped, failure } = await window.api.uploadFiles(scope!, dir);
                    if (sameSession() && (uploaded.length || failure)) {
                      cache.invalidateDirectory(name, path);
                      cache.invalidateQuota(name);
                      await refresh(true);
                    }
                    if (failure) throw new Error([
                      `Stopped at ${failure.file}. ${failure.message}`,
                      uploaded.length && `Uploaded ${uploaded.join(', ')}.`,
                      skipped?.length && `Skipped ${skipped.join(', ')}.`,
                    ].filter(Boolean).join(' '));
                  })}><Upload size={15} /> Upload files</button>
                <button type="button" class="button quiet" title="Refresh" aria-label="Refresh" disabled={listingLoading() || action.pending()} onClick={() => void action.run(() => refresh(true))}><RefreshCw size={15} /></button>
              </div>
            </Show>
          </PageHeader>
          <Show when={connected() && selection()} fallback={<Empty>Connect to rclone and add a remote to browse files.</Empty>}>
            <div class="file-toolbar">
              <label class="row">Remote
                <Select label="Remote" value={selection()} options={remotes().map((item) => ({
                  value: item.name,
                  label: item.isCrypt ? `${item.name} (encrypted)` : item.name,
                  icon: () => <ProviderIcon type={item.type} size="sm" />,
                }))}
                  onChange={(value) => go(value, '')} />
              </label>
              <div class="actions">
                <SearchField label="Filter filenames" value={filter()} onInput={setFilter} />
                <div class="segmented" role="group" aria-label="File view">
                  <button aria-label="List view" title="List view" aria-pressed={!grid()} onClick={() => setGrid(false)}><List size={16} /></button>
                  <button aria-label="Grid view" title="Grid view" aria-pressed={grid()} onClick={() => { if (!grid()) { inspect(undefined); setGridPage(0); setGrid(true); } }}><Grid2X2 size={16} /></button>
                </div>
              </div>
            </div>
            <DriveClientTip show={sharedClient()} />
            <nav class="breadcrumbs path" aria-label="Remote folder path">
              <button type="button" class="text-button" aria-current={!path() ? 'location' : undefined} onClick={() => go(selection(), '')}>{selection()}:</button>
              <For each={parts()}>{(part, index) => (
                <div class="row"><ChevronRight size={13} />
                  <button type="button" class="text-button" aria-current={index() === parts().length - 1 ? 'location' : undefined}
                    onClick={() => go(selection(), parts().slice(0, index() + 1).join('/'))}>{part}</button>
                </div>
              )}</For>
              <Show when={!grid()}><ColumnPicker visible={columns()} onToggle={toggleColumn} onReset={resetColumns} /></Show>
            </nav>
            <Show when={!grid()} fallback={
              <FileGrid entries={filtered()} selected={selected()} select={inspect} open={open}
                page={gridPage()} changePage={(page) => { inspect(undefined); setGridPage(page); }} />
            }>
              <FolderShelf entries={filtered()} open={open} />
              <FileTable selected={selected()} inspect={inspect} entries={filtered()} columns={activeColumns()} sort={sort()} onSort={toggleSort}
                directory={key()} query={filter()} ready={items() !== undefined} cache={cache}
                dialogEntry={edit()?.entry ?? deleting()} savedScroll={savedScroll} onSaveScroll={persistScroll}
                ref={(focus) => { focusFileRow = focus; }}
                renderCells={(row, tabIndex) => <BrowserEntryCells row={row} columns={activeColumns()} tabIndex={tabIndex}
                  actions={actions(row)} focusDetails={() => focusDetails(row)} open={() => open(row)}
                  prefetch={() => schedulePrefetch(row.entry)} cancelPrefetch={cancelPrefetch} />} />
            </Show>
            <Show when={listingLoading() && !items()?.length}><p class="empty" role="status">Loading files…</p></Show>
            <Show when={current()?.error}>{(error) => <p class="banner error" role="alert">{error()}</p>}</Show>
            <Show when={current() && !current()?.error && !listingLoading() && !filtered().length}><Empty>{filter() ? 'No matching files.' : 'This folder is empty.'}</Empty></Show>
            <Feedback action={action} />
            <footer class="file-footer">
              <span>{filtered().length} {filtered().length === 1 ? 'item' : 'items'}</span>
              <span>{remote()?.isCrypt ? 'Encrypted' : 'Direct remote'}</span>
              <Show when={currentQuota()?.value} fallback={<span class="secondary" title={currentQuota()?.error}>
                {!currentQuota() || currentQuota()?.loading ? 'Loading quota…' : 'Storage quota unavailable'}
              </span>}>
                {(value) => <Quota value={value()} />}
              </Show>
            </footer>
          </Show>
        </section>
        <Show when={selected()}>{(row) => (
          <BrowserDetails ref={(element) => { details = element; }} row={row()} remote={selection()} actions={actions(row())} open={() => open(row())} />
        )}</Show>
      </div>
      <Show when={edit()} keyed>{(item) => <PathDialog edit={item} platform={props.store.snapshot()?.daemon.hostPlatform ?? null}
        close={() => setEdit(undefined)} />}</Show>
      <Show when={deleting()} keyed>{(entry) => <DeleteDialog entry={entry} remove={() => remove(entry)}
        close={() => setDeleting(undefined)} />}</Show>
    </>
  );
}
