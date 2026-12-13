import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { ChevronDown, ChevronRight, FolderOpen } from 'lucide-solid';
import type { IndexedEntry } from '../lib/fileTypes';
import { formatBytes, formatTime } from '../lib/format';
import { EntryActions, entryIcons, type FileActions } from './BrowserTableControls';

const SHORTCUTS = 4;
export const GRID_PAGE_SIZE = 24;

function FolderArt() {
  const id = createUniqueId();
  return (
    <svg width="44" viewBox="0 0 56 46" aria-hidden="true">
      <defs><linearGradient id={id} x2="0" y2="1">
        <stop stop-color="var(--accent-text)" /><stop offset="1" stop-color="var(--color-accent)" />
      </linearGradient></defs>
      <path fill="var(--color-accent)" d="M3 38V9Q3 3 9 3H20L26 9H47Q53 9 53 15V38Z" />
      <rect x="8" y="12" width="40" height="23" rx="3" fill="var(--color-text)" />
      <path fill={`url(#${id})`} d="M1 21Q1 16 6 16H50Q55 16 55 21L53 37Q52 42 47 42H9Q4 42 3 37Z" />
      <path d="M22 26H34M22 30H30" stroke="var(--color-on-accent)" stroke-width="2" stroke-linecap="round" />
    </svg>
  );
}

interface ListingProps {
  entries: readonly IndexedEntry[];
  open: (row: IndexedEntry) => void;
}

export function FolderShelf(props: ListingProps) {
  const [expanded, setExpanded] = createSignal(true);
  const folders = createMemo(() => {
    const result: IndexedEntry[] = [];
    for (const row of props.entries) {
      if (row.entry.isDir) result.push(row);
      if (result.length === SHORTCUTS) break;
    }
    return result;
  });
  return (
    <Show when={folders().length}>
      <section class="folder-shelf">
        <button class="text-button row" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
          <Show when={expanded()} fallback={<ChevronRight size={14} />}><ChevronDown size={14} /></Show>Folder shortcuts
        </button>
        <Show when={expanded()}>
          <div class="folder-tiles">
            <For each={folders()}>{(row) => (
              <button type="button" title={row.entry.name} onClick={() => props.open(row)}>
                <FolderArt /><span>{row.entry.name}</span>
              </button>
            )}</For>
          </div>
        </Show>
      </section>
    </Show>
  );
}

export function FileGrid(props: ListingProps & { page: number; changePage: (index: number) => void; selected?: IndexedEntry; select: (row: IndexedEntry) => void }) {
  let pageInput!: HTMLInputElement;
  const last = () => Math.max(0, Math.ceil(props.entries.length / GRID_PAGE_SIZE) - 1);
  const current = () => Math.min(props.page, last());
  const rows = createMemo(() => props.entries.slice(current() * GRID_PAGE_SIZE, (current() + 1) * GRID_PAGE_SIZE));
  return (
    <section class="file-grid">
      <Show when={last()}>
        <div class="ledger-heading">
          <button class="button" disabled={!current()} onClick={() => props.changePage(current() - 1)}>Previous</button>
          <form class="row grid-jump" onSubmit={(event) => {
            event.preventDefault();
            props.changePage(pageInput.valueAsNumber - 1);
          }}>
            <label class="row">Page
              <input ref={pageInput} type="number" aria-label="Grid page" min="1" max={last() + 1} required value={current() + 1} />
              of {last() + 1}
            </label>
            <button class="button" type="submit">Go</button>
          </form>
          <button class="button" disabled={current() === last()} onClick={() => props.changePage(current() + 1)}>Next</button>
        </div>
      </Show>
      <div class="folder-tiles">
        <For each={rows()}>{(row) => (
          <button type="button" title={row.entry.name} aria-pressed={props.selected === row}
            onClick={() => props.select(row)} onDblClick={() => { if (row.entry.isDir) props.open(row); }}>
            <Show when={row.entry.isDir} fallback={<Dynamic component={entryIcons[row.type.kind]} size={32} />}><FolderArt /></Show>
            <span>{row.entry.name}</span>
          </button>
        )}</For>
      </div>
    </section>
  );
}

export function BrowserDetails(props: { ref: (element: HTMLElement) => void; row: IndexedEntry; remote: string; actions: FileActions; open: () => void }) {
  const entry = () => props.row.entry;
  return (
    <aside ref={props.ref} tabindex="-1" aria-label={`Details for ${entry().name}`} class="inspector file-details">
      <h2>{entry().isDir ? 'Folder' : 'File'} details</h2>
      <div class="file-art" data-kind={props.row.type.kind}>
        <Show when={entry().isDir} fallback={<Dynamic component={entryIcons[props.row.type.kind]} size={70} strokeWidth={1.2} />}><FolderArt /></Show>
      </div>
      <div><h2 class="selectable">{entry().name}</h2><small class="secondary path selectable">{props.remote}:{entry().path}</small></div>
      <div class="row">
        <Show when={entry().isDir}><button type="button" class="button primary" onClick={() => props.open()}><FolderOpen size={15} />Open</button></Show>
        <EntryActions {...props.actions} entry={entry()} detail />
      </div>
      <h3>Information</h3>
      <dl class="properties">
        <div><dt>Kind</dt><dd>{props.row.type.label}</dd></div>
        <Show when={!entry().isDir}><div><dt>Size</dt><dd>{formatBytes(entry().size)}</dd></div></Show>
        <div><dt>Modified</dt><dd>{formatTime(entry().modTime)}</dd></div>
        <Show when={entry().mimeType}><div><dt>MIME type</dt><dd>{entry().mimeType}</dd></div></Show>
        <Show when={entry().tier}><div><dt>Tier</dt><dd>{entry().tier}</dd></div></Show>
      </dl>
    </aside>
  );
}
