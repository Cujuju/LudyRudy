import { batch, createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, untrack, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import AnchoredPopover from '@cujuju/solidjs-anchored-popover';
import { GlassMenu } from '@cujuju/solidjs-glass-menu';
import {
  ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Download, File, FileArchive, FileCode,
  FileImage, FileMusic, FileSpreadsheet, FileText, FileVideoCamera, Folder, FolderPlus,
  Pencil, Presentation, RefreshCw, Settings, Trash2, Upload,
} from 'lucide-solid';
import type { RemoteEntry } from '@shared/types';
import { editedRemotePath, parentRemotePath } from '@shared/remotePath';
import { ProviderIcon } from '../components/ProviderIcon';
import { Quota } from '../components/Quota';
import { Drawer, Empty, Feedback, FormActions, PageHeader, SearchField, Select } from '../components/ui';
import { useAction } from '../lib/actions';
import {
  BROWSER_VIEW_KEY, HOVER_PREFETCH_DELAY_MS, browserLocation, createBrowserRequest, directoryKey, isBrowserView,
  type BrowserCache, type BrowserView,
} from '../lib/browserCache';
import {
  BROWSER_COLUMNS, DEFAULT_BROWSER_COLUMNS, indexEntries, isBrowserColumnList, nextSort, sortIndexedEntries,
  type BrowserColumnDef, type BrowserColumnKey, type FileKind, type IndexedEntry, type SortKey, type SortState,
} from '../lib/fileTypes';
import { formatBytes, formatTime } from '../lib/format';
import { readView, writeView } from '../lib/persisted';
import { createVirtualScroll } from '../lib/virtualRange';
import type { PageProps } from '../store';

type Edit = { label: string; initial: string; entry?: RemoteEntry; submit: (path: string) => Promise<void> };

const entryIcons: Record<FileKind, typeof File> = {
  folder: Folder, image: FileImage, video: FileVideoCamera, audio: FileMusic, spreadsheet: FileSpreadsheet,
  presentation: Presentation, code: FileCode, archive: FileArchive, pdf: FileText, document: FileText, text: FileText,
  file: File,
};

const FILE_ROW_HEIGHT = 53;
const FIRST_ENTRY_ROW_INDEX = 2;
const SCROLL_PERSIST_DEBOUNCE_MS = 250;
type Spacer = 'before' | 'between' | 'after';

function rowButtons(row: Element | null) {
  return row ? [...row.querySelectorAll<HTMLButtonElement>('button:enabled')] : [];
}

function rowEdgeButton(row: Element | null, last: boolean) {
  const buttons = rowButtons(row);
  return buttons[last ? buttons.length - 1 : 0];
}

function FileTable(props: {
  entries: readonly IndexedEntry[]; columns: readonly BrowserColumnDef[]; sort: SortState; onSort: (key: SortKey) => void;
  directory: string; query: string; ready: boolean; cache: BrowserCache; dialogEntry?: RemoteEntry;
  ref: (focusRow: (index: number) => void) => void;
  savedScroll: (key: string) => number;
  onSaveScroll: (top: number) => void;
  renderCells: (row: IndexedEntry, tabIndex: () => number) => JSX.Element;
}) {
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const [headerHeight, setHeaderHeight] = createSignal(0);
  const [focused, setFocused] = createSignal<RemoteEntry>();
  const rowCount = createMemo(() => props.entries.length);
  const virtualScroll = createMemo(() => createVirtualScroll(rowCount(), viewportHeight(), FILE_ROW_HEIGHT));
  let viewport!: HTMLDivElement;
  let header!: HTMLTableSectionElement;
  let restoreDirectoryScroll = true;
  let restoredScroll: { logical: number; physical: number } | undefined;
  let updatingRows = false;

  function saveScroll(top: number): void {
    untrack(() => {
      if (!props.ready || props.query) return;
      props.cache.saveScroll(props.directory, top);
      props.onSaveScroll(top);
    });
  }

  function applyRestoredScroll(top: number): void {
    const scroll = virtualScroll();
    const physical = scroll.toPhysical(top);
    viewport.scrollTop = physical;
    restoredScroll = { logical: top, physical: viewport.scrollTop };
    preserveFocus(() => setScrollTop(viewport.scrollTop));
    saveScroll(scroll.toLogical(physical));
  }

  function trackScroll(): void {
    const top = viewport.scrollTop;
    if (top === restoredScroll?.physical) return;
    restoredScroll = undefined;
    preserveFocus(() => setScrollTop(top));
    saveScroll(virtualScroll().toLogical(top));
  }

  function preserveFocus(update: () => void) {
    const active = document.activeElement;
    updatingRows = true;
    try {
      update();
    } finally {
      updatingRows = false;
    }
    if (active instanceof HTMLElement && viewport.contains(active) && document.activeElement === document.body) {
      active.focus({ preventScroll: true });
    }
  }

  onMount(() => {
    props.ref(focusRow);
    const measure = () => preserveFocus(() => batch(() => {
      const height = header.getBoundingClientRect().height;
      setHeaderHeight(height);
      setViewportHeight(viewport.clientHeight - height);
    }));
    const resize = new ResizeObserver(measure);
    resize.observe(viewport);
    resize.observe(header);
    measure();
    onCleanup(() => resize.disconnect());
  });

  createEffect(on([() => props.directory, () => props.query, () => props.ready, virtualScroll], ([key, query, ready, scroll], previous) => {
    if (key !== previous?.[0]) {
      setFocused(undefined);
      restoreDirectoryScroll = true;
    } else if (query !== previous[1]) {
      restoreDirectoryScroll = false;
    } else if (previous[2] || !ready) {
      if (previous[3] !== scroll) {
        applyRestoredScroll(restoredScroll?.logical ?? previous[3].toLogical(scrollTop()));
      }
      return;
    }
    const top = ready && !query && restoreDirectoryScroll
      ? props.cache.restoreScroll(key, props.savedScroll(key)) : 0;
    applyRestoredScroll(top);
  }));

  const pinnedIndex = createMemo(() => {
    const pin = props.dialogEntry ?? focused();
    return pin ? props.entries.findIndex(({ entry }) => entry === pin) : -1;
  });
  const visible = createMemo(() => {
    const entries = props.entries;
    const { ranges, after } = virtualScroll().layout(scrollTop(), pinnedIndex());
    const rows: (IndexedEntry | Spacer)[] = [];
    const offsets = new Map<IndexedEntry | Spacer, number>();
    let previousEnd = 0;
    for (const { start, end, before } of ranges) {
      if (start > previousEnd) {
        const spacer = previousEnd ? 'between' : 'before';
        rows.push(spacer);
        offsets.set(spacer, before);
      }
      for (let index = start; index < end; index++) {
        const row = entries[index]!;
        rows.push(row);
        offsets.set(row, index + FIRST_ENTRY_ROW_INDEX);
      }
      previousEnd = end;
    }
    if (previousEnd < entries.length) {
      rows.push('after');
      offsets.set('after', after);
    }
    return { rows, offsets };
  });

  // Native Tab into a hidden row scrolls physical pixels, which compression turns into a jump.
  // Tab order and tabRowBoundary share this rule: only fully visible rows are tabbable.
  const visibleRows = createMemo(() => virtualScroll().visibleRows(scrollTop()));
  function isRowTabbable(index: number): boolean {
    const { first, last } = visibleRows();
    return index >= first && index <= last;
  }

  function isHorizontallyOutside(element: Element): boolean {
    const view = viewport.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return box.left < view.left || box.right > view.left + viewport.clientWidth;
  }

  function revealHorizontally(target: HTMLElement): void {
    const view = viewport.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    const right = view.left + viewport.clientWidth;
    if (box.left < view.left) viewport.scrollLeft = Math.max(0, viewport.scrollLeft - (view.left - box.left));
    else if (box.right > right) viewport.scrollLeft += box.right - right;
  }

  function focusControl(target: HTMLElement | null): void {
    if (!target) {
      viewport.focus({ preventScroll: true });
      return;
    }
    revealHorizontally(target);
    target.focus({ preventScroll: true });
  }

  function revealRow(index: number) {
    viewport.scrollTop = virtualScroll().rowScrollTop(index, viewport.scrollTop);
    trackScroll();
    return viewport.querySelector(`tr[aria-rowindex="${index + FIRST_ENTRY_ROW_INDEX}"]`);
  }

  function focusRow(index: number) {
    focusControl(index < 0 ? null : rowEdgeButton(revealRow(index), false) ?? null);
  }

  function tabRowBoundary(event: KeyboardEvent & { currentTarget: HTMLTableRowElement }, rowIndex: number) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const row = event.currentTarget;
    const backwards = event.shiftKey;
    const buttons = rowButtons(row);
    const activeIndex = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
    if (activeIndex < 0) return;

    const current = rowIndex - FIRST_ENTRY_ROW_INDEX;
    const nextInRow = activeIndex + (backwards ? -1 : 1);
    if (nextInRow >= 0 && nextInRow < buttons.length) {
      if (isRowTabbable(current) && !isHorizontallyOutside(buttons[nextInRow]!)) return;
      const target = rowButtons(revealRow(current))[nextInRow];
      if (!target) return;
      event.preventDefault();
      focusControl(target);
      return;
    }

    const adjacent = current + (backwards ? -1 : 1);
    if (adjacent < 0 || adjacent >= props.entries.length) return;
    const sibling = backwards ? row.previousElementSibling : row.nextElementSibling;
    const existingTarget = sibling?.classList.contains('virtual-spacer') ? undefined : rowEdgeButton(sibling, backwards);
    if (existingTarget && isRowTabbable(adjacent) && !isHorizontallyOutside(existingTarget)) return;
    const target = rowEdgeButton(revealRow(adjacent), backwards);
    if (!target) return;
    event.preventDefault();
    focusControl(target);
  }

  return (
    <div class="table-scroll" ref={viewport} tabIndex={0} role="region" aria-label="File list"
      style={{ '--file-row-height': `${FILE_ROW_HEIGHT}px`, 'scroll-padding-top': `${headerHeight()}px` }}
      onScroll={trackScroll}>
      <table class="file-table" aria-label="Remote files" aria-rowcount={props.entries.length + 1}
        style={{ '--file-metadata-count': props.columns.length }}>
        <colgroup>
          <col />
          <For each={props.columns}>{(col) => <col class="file-metadata-column" data-column={col.key} />}</For>
          <col class="file-actions-column" />
        </colgroup>
        <thead ref={header}>
          <tr aria-rowindex={1}>
            <SortHeader label="Name" sortKey="name" sort={props.sort} onSort={props.onSort} />
            <For each={props.columns}>{(col) => <SortHeader label={col.label} sortKey={col.key} sort={props.sort} onSort={props.onSort} />}</For>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          <For each={visible().rows}>{(row) => typeof row === 'string' ? (
            <tr aria-hidden="true" class="virtual-spacer">
              <td colSpan={props.columns.length + 2} style={{ height: `${visible().offsets.get(row)}px` }} />
            </tr>
          ) : (
            <tr data-entry={row.entry.path} aria-rowindex={visible().offsets.get(row)}
              onKeyDown={(event) => tabRowBoundary(event, visible().offsets.get(row)!)}
              onFocusIn={() => setFocused(row.entry)} onFocusOut={(event) => {
                if (updatingRows || props.dialogEntry === row.entry) return;
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                  setFocused((entry) => entry === row.entry ? undefined : entry);
                }
              }}>
              {props.renderCells(row, () => isRowTabbable(visible().offsets.get(row)! - FIRST_ENTRY_ROW_INDEX) ? 0 : -1)}
            </tr>
          )}</For>
        </tbody>
      </table>
    </div>
  );
}

function SortHeader(props: { label: string; sortKey: SortKey; sort: SortState; onSort: (key: SortKey) => void }) {
  const active = () => props.sort.key === props.sortKey;
  const ariaSort = () => (active() ? (props.sort.direction === 'asc' ? 'ascending' : 'descending') : 'none');
  return (
    <th aria-sort={ariaSort()}>
      <button type="button" class="sort-button" title={props.label} data-active={active()} onClick={() => props.onSort(props.sortKey)}>
        <span>{props.label}</span>
        <Show when={active()} fallback={<ArrowUpDown size={13} class="sort-icon" aria-hidden="true" />}>
          <Show when={props.sort.direction === 'asc'} fallback={<ArrowDown size={13} class="sort-icon" aria-hidden="true" />}>
            <ArrowUp size={13} class="sort-icon" aria-hidden="true" />
          </Show>
        </Show>
      </button>
    </th>
  );
}

function PathDialog(props: { edit: Edit; platform: string | null; close: () => void }) {
  const action = useAction();
  let input!: HTMLTextAreaElement;
  return (
    <Drawer title={props.edit.label} busy={action.pending()} close={props.close}>
      <form class="form-stack" onSubmit={(event) => {
        event.preventDefault();
        void action.run(() => untrack(() => {
          return props.edit.submit(editedRemotePath(input.value, props.edit.initial, props.platform));
        })).then((ok) => { if (ok) props.close(); });
      }}>
        <label class="field">Path on this remote<textarea ref={input} class="path" rows={2} required value={props.edit.initial}
          disabled={action.pending()} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} /></label>
        <Feedback action={action} />
        <FormActions label={props.edit.label} close={props.close} busy={action.pending()} />
      </form>
    </Drawer>
  );
}

function DeleteDialog(props: { entry: RemoteEntry; remove: () => Promise<void>; close: () => void }) {
  const action = useAction();
  const question = () => props.entry.isDir ? `Delete ${props.entry.name} and everything inside it?` : `Delete ${props.entry.name}?`;
  return (
    <Drawer title="Delete" busy={action.pending()} close={props.close}>
      <form class="form-stack" onSubmit={(event) => {
        event.preventDefault();
        void action.run(props.remove);
      }}>
        <p class="file-delete-question">{question()}</p>
        <Feedback action={action} />
        <footer class="form-actions">
          <button type="button" class="button" disabled={action.pending()} onClick={() => props.close()}>Cancel</button>
          <button type="submit" class="button danger" disabled={action.pending()}>{action.pending() ? 'Working…' : 'Delete'}</button>
        </footer>
      </form>
    </Drawer>
  );
}

function EntryCell(props: { col: BrowserColumnKey; entry: RemoteEntry; typeLabel: string }) {
  return (
    <Switch>
      <Match when={props.col === 'type'}><td class="secondary nowrap" title={props.typeLabel}>{props.typeLabel}</td></Match>
      <Match when={props.col === 'size'}><td class="secondary numeric nowrap">{props.entry.isDir ? '—' : formatBytes(props.entry.size)}</td></Match>
      <Match when={props.col === 'modTime'}><td class="secondary numeric nowrap">{formatTime(props.entry.modTime)}</td></Match>
      <Match when={props.col === 'mimeType'}><td class="secondary path nowrap" title={props.entry.mimeType}>{props.entry.mimeType || '—'}</td></Match>
      <Match when={props.col === 'id'}><td class="secondary path nowrap" title={props.entry.id}>{props.entry.id || '—'}</td></Match>
      <Match when={props.col === 'tier'}><td class="secondary nowrap" title={props.entry.tier}>{props.entry.tier || '—'}</td></Match>
      <Match when={props.col === 'encrypted'}><td class="secondary path nowrap" title={props.entry.encrypted}>{props.entry.encrypted || '—'}</td></Match>
    </Switch>
  );
}

function ColumnPicker(props: { visible: readonly BrowserColumnKey[]; onToggle: (key: BrowserColumnKey) => void; onReset: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  return (
    <>
      <button ref={setAnchor} type="button" class="icon-button column-picker-trigger" aria-label="Configure columns" title="Configure columns" aria-haspopup="dialog" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
        <Settings size={15} aria-hidden="true" />
      </button>
      <AnchoredPopover open={open} anchor={anchor} onDismiss={() => setOpen(false)} placement="below-end">
        <GlassMenu class="column-picker-panel" surface="plain" tabIndex={-1}>
          <div class="column-picker" role="group" aria-label="Visible columns">
            <div class="column-picker-header">
              <span>Columns</span>
              <button type="button" class="text-button" onClick={() => props.onReset()}>Reset</button>
            </div>
            <For each={BROWSER_COLUMNS}>{(col) => (
              <label class="column-picker-row">
                <input type="checkbox" checked={props.visible.includes(col.key)} onChange={() => props.onToggle(col.key)} />
                <span>{col.label}</span>
              </label>
            )}</For>
          </div>
        </GlassMenu>
      </AnchoredPopover>
    </>
  );
}

export function Browser(props: PageProps) {
  return <Show when={props.store.browserSession()} keyed><BrowserSession {...props} /></Show>;
}

function BrowserSession(props: PageProps) {
  const initialView = readView<BrowserView | undefined>(BROWSER_VIEW_KEY, undefined, isBrowserView);
  const [filter, setFilter] = createSignal('');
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
  const target = () => props.store.browserTarget() ?? initialView;
  const location = createMemo(() => browserLocation(target(), remotes()));
  const selection = createMemo(() => location()?.remote ?? '');
  const path = createMemo(() => location()?.path ?? '');
  const remote = () => remotes().find(({ name }) => name === selection());
  const key = createMemo(() => directoryKey(selection(), path()));
  const request = createMemo(() => connected() && selection() ? { remote: selection(), path: path(), key: key() } : false);
  const cache = untrack(() => props.store.browserCache);
  let savedView = initialView;
  let scrollTimer: number | undefined;
  let prefetchTimer: number | undefined;
  let focusFileRow: ((index: number) => void) | undefined;
  const session = untrack(() => props.store.browserSession());
  const sameSession = () => untrack(() => props.store.browserSession()) === session;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    cancelPrefetch();
    flushScroll();
  });
  const listing = createBrowserRequest({
    key: (target: { key: string; remote: string; path: string }) => target.key,
    peek: ({ remote, path }) => {
      const cached = cache.peekDirectory(remote, path);
      return cached && { value: cached.items, fresh: cached.fresh };
    },
    fetch: ({ remote, path }, force) => cache.loadDirectory(remote, path, () => window.api.browse(remote, path), { force }),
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
  const savedScroll = (directory: string) =>
    savedView && directoryKey(savedView.remote, savedView.path) === directory ? savedView.top : 0;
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

  function cancelPrefetch(): void {
    window.clearTimeout(prefetchTimer);
    prefetchTimer = undefined;
  }

  function schedulePrefetch(directory: string): void {
    cancelPrefetch();
    const name = selection();
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = undefined;
      if (!listingLoading() && sameSession()) {
        cache.prefetchDirectory(name, directory, () => window.api.browse(name, directory));
      }
    }, HOVER_PREFETCH_DELAY_MS);
  }

  const go = (name: string, next: string) => {
    action.clear();
    batch(() => {
      setFilter('');
      props.store.setBrowserTarget({ remote: name, path: next });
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
    const name = selection();
    const directory = path();
    setEdit({ label: 'Create folder', initial: directory ? directory + '/' : '', submit: async (target) => {
      await window.api.mkdir(name, target);
      if (!sameSession()) return;
      cache.invalidateDirectory(name, directory);
      cache.invalidateDirectory(name, parentRemotePath(target));
      await refresh(false);
    } });
  }

  function rename(entry: RemoteEntry) {
    const name = selection();
    const from = entry.path;
    setEdit({ label: 'Rename or move', initial: from, entry, submit: async (target) => {
      if (from === target) return;
      try {
        if (entry.isDir) await window.api.moveDirectory(name, from, target);
        else await window.api.moveFile(name, from, name, target);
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
    await (isDir ? window.api.purge(name, target) : window.api.deleteFile(name, target));
    if (!sameSession()) return;
    if (entry.isDir) cache.invalidatePrefix(name, target);
    cache.invalidateDirectory(name, parentRemotePath(target));
    cache.invalidateQuota(name);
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
    if (key() === directory.key) focusFileRow?.(Math.min(index, filtered().length - 1));
  }

  return (
    <>
      <PageHeader title="Browser" description="Work with files and folders on a configured remote." />
      <Show when={connected() && selection()} fallback={<Empty>Connect to rclone and add a remote to browse files.</Empty>}>
        <section class="panel file-panel">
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
              <button type="button" class="button" onClick={newFolder}><FolderPlus size={15} /> New folder</button>
              <button type="button" class="button" disabled={!nativeTransfers() || action.pending()}
                title={nativeTransfers() ? undefined : 'File uploads require the managed daemon.'} onClick={() => void action.run(async () => {
                  const name = untrack(selection);
                  const dir = untrack(path);
                  const { uploaded, skipped, failure } = await window.api.uploadFiles(name, dir);
                  if (sameSession() && (uploaded.length || failure)) {
                    cache.invalidateDirectory(name, dir);
                    cache.invalidateQuota(name);
                    await refresh(true);
                  }
                  if (failure) throw new Error([
                    `Stopped at ${failure.file}. ${failure.message}`,
                    uploaded.length && `Uploaded ${uploaded.join(', ')}.`,
                    skipped?.length && `Skipped ${skipped.join(', ')}.`,
                  ].filter(Boolean).join(' '));
                })}><Upload size={15} /> Upload files</button>
              <button type="button" class="button" disabled={listingLoading() || action.pending()} onClick={() => void action.run(() => refresh(true))}><RefreshCw size={15} /> Refresh</button>
            </div>
          </div>
          <nav class="breadcrumbs path" aria-label="Remote folder path">
            <button type="button" class="text-button" aria-current={!path() ? 'location' : undefined} onClick={() => go(selection(), '')}>{selection()}:</button>
            <For each={parts()}>{(part, index) => (
              <div class="row"><ChevronRight size={13} />
                <button type="button" class="text-button" aria-current={index() === parts().length - 1 ? 'location' : undefined}
                  onClick={() => go(selection(), parts().slice(0, index() + 1).join('/'))}>{part}</button>
              </div>
            )}</For>
            <ColumnPicker visible={columns()} onToggle={toggleColumn} onReset={resetColumns} />
          </nav>
          <FileTable entries={filtered()} columns={activeColumns()} sort={sort()} onSort={toggleSort}
            directory={key()} query={filter()} ready={items() !== undefined} cache={cache}
            dialogEntry={edit()?.entry ?? deleting()} savedScroll={savedScroll} onSaveScroll={persistScroll}
            ref={(focus) => { focusFileRow = focus; }}
            renderCells={({ entry, type }, tabIndex) => {
              const name = () => <><Dynamic component={entryIcons[type.kind]} size={16} class="entry-icon"
                data-kind={type.kind} aria-hidden="true" /><span class="entry-name" title={entry.name}>{entry.name}</span></>;
              return (
                <>
                  <td>
                    <Show when={entry.isDir} fallback={<span class="row">{name()}</span>}>
                      <button type="button" class="text-button row" tabIndex={tabIndex()} onClick={() => go(selection(), entry.path)}
                        onPointerEnter={() => schedulePrefetch(entry.path)} onPointerLeave={cancelPrefetch}
                        onFocus={() => schedulePrefetch(entry.path)} onBlur={cancelPrefetch}>{name()}</button>
                    </Show>
                  </td>
                  <For each={activeColumns()}>{(col) => <EntryCell col={col.key} entry={entry} typeLabel={type.label} />}</For>
                  <td><div class="actions">
                    <Show when={!entry.isDir}>
                      <button type="button" class="icon-button" aria-label="Download" tabIndex={tabIndex()}
                        disabled={!nativeTransfers() || action.pending()}
                        title={nativeTransfers() ? 'Download' : 'File downloads require the managed daemon.'}
                        onClick={() => void action.run(() => untrack(() => window.api.downloadFile(selection(), entry.path, entry.name)))}>
                        <Download size={15} aria-hidden="true" />
                      </button>
                    </Show>
                    <button type="button" class="icon-button" aria-label="Rename or move" tabIndex={tabIndex()} title="Rename or move" onClick={() => rename(entry)}>
                      <Pencil size={15} aria-hidden="true" />
                    </button>
                    <button type="button" class="icon-button danger-text" aria-label="Delete" tabIndex={tabIndex()} title="Delete" onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      setDeleting(entry);
                    }}><Trash2 size={15} aria-hidden="true" /></button>
                  </div></td>
                </>
              );
            }} />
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
        </section>
      </Show>
      <Show when={edit()} keyed>{(item) => <PathDialog edit={item} platform={props.store.snapshot()?.daemon.hostPlatform ?? null}
        close={() => setEdit(undefined)} />}</Show>
      <Show when={deleting()} keyed>{(entry) => <DeleteDialog entry={entry} remove={() => remove(entry)}
        close={() => setDeleting(undefined)} />}</Show>
    </>
  );
}
