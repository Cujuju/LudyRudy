import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-solid';
import type { RemoteEntry } from '@shared/types';
import type { BrowserCache } from '../lib/browserCache';
import type { BrowserColumnDef, IndexedEntry, SortKey, SortState } from '../lib/fileTypes';
import { createVirtualScroll } from '../lib/virtualRange';

const FILE_ROW_HEIGHT = 53;
const FIRST_ENTRY_ROW_INDEX = 2;
type Spacer = 'before' | 'between' | 'after';

function rowButtons(row: Element | null) {
  return row ? [...row.querySelectorAll<HTMLButtonElement>('button:enabled')] : [];
}

function rowEdgeButton(row: Element | null, last: boolean) {
  const buttons = rowButtons(row);
  return buttons[last ? buttons.length - 1 : 0];
}

export function FileTable(props: {
  entries: readonly IndexedEntry[]; columns: readonly BrowserColumnDef[]; sort: SortState; onSort: (key: SortKey) => void;
  directory: string; query: string; ready: boolean; cache: BrowserCache; dialogEntry?: RemoteEntry;
  ref: (focusRow: (index: number) => void) => void;
  savedScroll: (key: string) => number;
  onSaveScroll: (top: number) => void;
  selected?: IndexedEntry; inspect: (row: IndexedEntry) => void;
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
            <tr data-entry={row.entry.path} classList={{ selected: props.selected === row }} aria-rowindex={visible().offsets.get(row)}
              onClick={(event) => { if (!(event.target as Element).closest('button')) props.inspect(row); }}
              onKeyDown={(event) => tabRowBoundary(event, visible().offsets.get(row)!)}
              onFocusIn={() => { setFocused(row.entry); props.inspect(row); }} onFocusOut={(event) => {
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
