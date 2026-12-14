import { batch, createEffect, createMemo, createSignal, Index, on, onCleanup, Show, untrack } from 'solid-js';
import { BrowserDetails, FileGrid, FolderShelf, GRID_PAGE_SIZE } from './BrowserDetails';
import { BrowserEntryCells, ColumnPicker } from './BrowserTableControls';
import { ArrowLeftRight, ChevronRight, FolderPlus, Grid2X2, List, RefreshCw, Upload } from 'lucide-solid';
import type { DirectoryRef, RemoteEntry } from '@shared/types';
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
  browserBreadcrumbs, breadcrumbTarget, createBrowserMutations, createSavedViewport,
  openDirectoryTarget, persistedBrowserView, type BrowserTarget,
} from '../lib/browserNavigation';
import {
  BROWSER_COLUMNS, DEFAULT_BROWSER_COLUMNS, indexEntries, isBrowserColumnList, splitListing, FOLDER_TILE_LIMIT, nextSort, sortIndexedEntries,
  type BrowserColumnKey, type IndexedEntry, type SortKey, type SortState,
} from '../lib/fileTypes';
import { readView, writeView } from '../lib/persisted';
import type { PageProps } from '../store';
import { DeleteDialog, PathDialog } from './BrowserDialogs';
import { FileTable } from './BrowserFileTable';

export function Browser(props: PageProps) {
  return <Show when={props.store.browserSession()} keyed><BrowserSession {...props} /></Show>;
}

function BrowserSession(props: PageProps) {
  const rawInitial = readView<BrowserView | undefined>(BROWSER_VIEW_KEY, undefined, isBrowserView);
  const initialView = rawInitial && persistedBrowserView(rawInitial);
  const [filter, setFilter] = createSignal(untrack(() => props.store.browserTarget()?.filename) ?? '');
  const [sort, setSort] = createSignal<SortState>({ key: 'name', direction: 'asc' });
  const [columns, setColumns] = createSignal<BrowserColumnKey[]>(
    readView('browser.columns', [...DEFAULT_BROWSER_COLUMNS], isBrowserColumnList),
  );
  const action = useAction();
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const connected = createMemo(() => props.store.snapshot()?.daemon.state === 'running');
  const nativeTransfers = () => props.store.snapshot()?.daemon.mode === 'managed';
  const target = (): BrowserTarget | undefined => props.store.browserTarget() ?? initialView;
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
  const breadcrumbs = createMemo(() => {
    const dir = directory();
    const view = target();
    const trail = view?.remote === dir.remote && view.path === dir.path ? view.trail : undefined;
    return browserBreadcrumbs(dir, trail);
  });
  const key = createMemo(() => directoryKey(selection(), path(), directory().id));
  const request = createMemo(() => connected() && selection() ? { ...directory(), key: key() } : false);
  const cache = untrack(() => props.store.browserCache);
  const viewport = createSavedViewport({
    initialView,
    directory,
    write: (view) => writeView(BROWSER_VIEW_KEY, view),
  });
  let prefetchTimer: number | undefined;
  let focusFileRow: ((index: number) => void) | undefined;
  const session = untrack(() => props.store.browserSession());
  const scope = untrack(() => props.store.daemonScope());
  const sameSession = () => untrack(() => props.store.browserSession()) === session;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    cancelPrefetch();
    viewport.flush();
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
  const groups = createMemo(() => splitListing(filtered()));
  const [showAll, setShowAll] = createSignal(false);
  const allFolders = () => showAll() && groups().folders.length > FOLDER_TILE_LIMIT;
  const rows = () => allFolders() ? groups().folders : groups().files;
  const defaultRow = () => rows()[0] ?? groups().folders[0];
  createEffect(on([key, filter, grid], () => setShowAll(false)));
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
  const open = (row: IndexedEntry) => go(openDirectoryTarget(untrack(breadcrumbs), {
    remote: untrack(selection),
    path: row.entry.path,
    id: row.entry.id,
  }));
  const actions = (row: IndexedEntry) => ({
    get nativeTransfers() { return nativeTransfers(); },
    get pending() { return action.pending(); },
    writable: !!scope,
    download: () => void action.run(() => untrack(() => window.api.downloadFile(
      scope!, { parent: directory(), name: row.entry.name, id: row.entry.id }, row.entry.name,
    ))),
    rename: () => mutations.rename(row.entry),
    remove: () => mutations.confirmDelete(row.entry),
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

  createEffect(on([key, items], ([viewKey, entries]) => {
    if (entries) viewport.syncLoaded(viewKey, cache.restoreScroll);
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

  const go = (next: BrowserTarget) => {
    action.clear();
    batch(() => {
      setFilter('');
      props.store.setBrowserTarget(next);
    });
  };
  const refresh = async (withQuota = true) => {
    if (disposed || !sameSession()) return;
    const target = untrack(request);
    if (!target) return;
    if (withQuota) void quota.load(target.remote, true);
    await listing.load(target, true);
  };
  const mutations = createBrowserMutations({
    directory,
    key,
    filtered: rows,
    grid,
    scope,
    sameSession,
    disposed: () => disposed,
    cache,
    updatePreview: listing.updatePreview,
    refresh,
    focusFileRow: (index) => focusFileRow?.(rows().length ? Math.max(0, index) : -1),
  });

  return (
    <>
      <div class="workspace browser-workspace">
        <section class="file-panel">
          <PageHeader title="Browser">
            <Show when={connected() && selection()}>
              <div class="actions">
                <button type="button" class="button quiet" title="Refresh" aria-label="Refresh" disabled={listingLoading() || action.pending()} onClick={() => void action.run(() => refresh(true))}><RefreshCw size={15} /></button>
                <button type="button" class="button" disabled={!scope} onClick={mutations.newFolder}><FolderPlus size={15} /> New folder</button>
                <button type="button" class="button primary" disabled={!scope || !nativeTransfers() || action.pending()}
                  title={nativeTransfers() ? undefined : 'File uploads require the managed daemon.'}
                  onClick={() => void action.run(mutations.upload)}><Upload size={15} /> Upload files</button>
              </div>
            </Show>
          </PageHeader>
          <Show when={connected() && selection()} fallback={<Empty>Connect to rclone and add a remote to browse files.</Empty>}>
            <div class="file-toolbar">
              <div class="remote-path row">
                <Select label="Remote" value={selection()} options={remotes().map((item) => ({
                  value: item.name,
                  label: item.isCrypt ? `${item.name} (encrypted)` : item.name,
                  icon: () => <ProviderIcon type={item.type} size="lg" />,
                }))}
                  onChange={(value) => go({ remote: value, path: '' })} />
                <nav class="breadcrumbs" aria-label="Remote folder path">
                  <ChevronRight size={13} /><button type="button" class="text-button" aria-current={!path() ? 'location' : undefined} onClick={() => go({ remote: selection(), path: '' })}>Root</button>
                  <Index each={breadcrumbs()}>{(crumb, index) => (
                    <div class="row"><ChevronRight size={13} />
                      <button type="button" class="text-button" aria-current={index === breadcrumbs().length - 1 ? 'location' : undefined}
                        onClick={() => { const next = breadcrumbTarget(breadcrumbs(), index); if (next) go(next); }}>{crumb().name}</button>
                    </div>
                  )}</Index>
                </nav>
              </div>
              <div class="actions">
                <SearchField label="Filter filenames" value={filter()} onInput={setFilter} />
                <div class="segmented" role="group" aria-label="File view">
                  <button aria-label="List view" title="List view" aria-pressed={!grid()} onClick={() => setGrid(false)}><List size={16} /></button>
                  <button aria-label="Grid view" title="Grid view" aria-pressed={grid()} onClick={() => { if (!grid()) { inspect(undefined); setGridPage(0); setGrid(true); } }}><Grid2X2 size={16} /></button>
                </div>
              </div>
            </div>
            <DriveClientTip show={sharedClient()} />
            <Show when={!grid()} fallback={
              <FileGrid entries={filtered()} selected={selected()} select={inspect} open={open}
                page={gridPage()} changePage={(page) => { inspect(undefined); setGridPage(page); }} />
            }>
              <FolderShelf entries={groups().folders} open={open} details={focusDetails} selected={selected()}
                prefetch={(row) => schedulePrefetch(row.entry)} cancelPrefetch={cancelPrefetch}
                all={allFolders()} toggle={() => { setShowAll(!allFolders()); inspect(undefined); }} />
              <div class="listing-heading row">
                <Show when={!allFolders()}><h2>Files</h2><span class="secondary">{rows().length}</span></Show>
                <ColumnPicker visible={columns()} onToggle={toggleColumn} onReset={resetColumns} />
              </div>
              <FileTable selected={selected()} inspect={inspect} entries={rows()} columns={activeColumns()} sort={sort()} onSort={toggleSort}
                directory={key()} query={allFolders() ? `folders:${filter()}` : filter()} ready={items() !== undefined} cache={cache}
                dialogEntry={mutations.edit()?.entry ?? mutations.deleting()?.entry} savedScroll={viewport.savedScroll} onSaveScroll={viewport.persist}
                ref={(focus) => { focusFileRow = focus; }}
                renderCells={(row, tabIndex) => <BrowserEntryCells row={row} columns={activeColumns()} tabIndex={tabIndex}
                  focusDetails={() => focusDetails(row)} open={() => open(row)}
                  prefetch={() => schedulePrefetch(row.entry)} cancelPrefetch={cancelPrefetch} />} />
            </Show>
            <Show when={listingLoading() && !items()?.length}><p class="empty" role="status">Loading files…</p></Show>
            <Show when={current()?.error}>{(error) => <p class="banner error" role="alert">{error()}</p>}</Show>
            <Show when={current() && !current()?.error && !listingLoading() && !filtered().length}><Empty>{filter() ? 'No matching files.' : 'This folder is empty.'}</Empty></Show>
            <Feedback action={action} />
            <footer class="file-footer">
              <span class="row"><ArrowLeftRight size={14} />{remote()?.isCrypt ? 'Encrypted' : 'Direct remote'}</span>
              <span>{filtered().length} {filtered().length === 1 ? 'item' : 'items'}</span>
              <Show when={currentQuota()?.value} fallback={<span class="secondary" title={currentQuota()?.error}>
                {!currentQuota() || currentQuota()?.loading ? 'Loading quota…' : 'Storage quota unavailable'}
              </span>}>
                {(value) => <Quota value={value()} inline />}
              </Show>
            </footer>
          </Show>
        </section>
        <Show when={selected()}>{(row) => (
          <BrowserDetails ref={(element) => { details = element; }} row={row()} remote={selection()} provider={remote()?.type} actions={actions(row())} open={() => open(row())} />
        )}</Show>
      </div>
      <Show when={mutations.edit()} keyed>{(item) => <PathDialog edit={item} platform={props.store.snapshot()?.daemon.hostPlatform ?? null}
        close={() => mutations.setEdit(undefined)} />}</Show>
      <Show when={mutations.deleting()} keyed>{(item) => <DeleteDialog entry={item.entry} remove={() => mutations.remove(item)}
        close={() => mutations.setDeleting(undefined)} />}</Show>
    </>
  );
}
