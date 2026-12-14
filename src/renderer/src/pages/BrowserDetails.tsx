import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { AudioLines, Calendar, ChevronDown, ChevronRight, Clapperboard, File, FileText, FileType, Folder, FolderOpen, HardDrive, Image, Info, ArrowUpRight } from 'lucide-solid';
import { FOLDER_TILE_LIMIT, type IndexedEntry } from '../lib/fileTypes';
import { formatBytes, formatDate, formatTime } from '../lib/format';
import { EntryActions, entryIcons, type FileActions } from './BrowserTableControls';
import { ProviderIcon } from '../components/ProviderIcon';

export const GRID_PAGE_SIZE = 24;

const folderIcons = new Map([
  ['audio', AudioLines], ['music', AudioLines], ['exports', ArrowUpRight], ['footage', Clapperboard],
  ['videos', Clapperboard], ['photos', Image], ['stills', Image], ['pictures', Image], ['documents', FileText],
]);

function FolderArt(props: { name: string }) {
  const id = createUniqueId();
  return (
    <svg width="44" viewBox="0 0 56 46" aria-hidden="true">
      <defs><linearGradient id={id} x2="0" y2="1">
        <stop stop-color="var(--accent-text)" /><stop offset="1" stop-color="var(--color-accent)" />
      </linearGradient></defs>
      <path fill="var(--color-accent)" d="M3 38V9Q3 3 9 3H20L26 9H47Q53 9 53 15V38Z" />
      <rect x="8" y="12" width="40" height="23" rx="3" fill="var(--color-text)" />
      <path fill={`url(#${id})`} d="M1 21Q1 16 6 16H50Q55 16 55 21L53 37Q52 42 47 42H9Q4 42 3 37Z" />
      <Dynamic component={folderIcons.get(props.name.toLowerCase()) ?? Folder} x={20} y={21} width={16} height={16} color="var(--color-on-accent)" />
    </svg>
  );
}

interface ListingProps {
  entries: readonly IndexedEntry[];
  open: (row: IndexedEntry) => void;
}

export function FolderShelf(props: ListingProps & {
  selected?: IndexedEntry; all: boolean; toggle: () => void; details: (row: IndexedEntry) => void;
  prefetch: (row: IndexedEntry) => void; cancelPrefetch: () => void;
}) {
  const [expanded, setExpanded] = createSignal(true);
  const tiles = createMemo(() => props.entries.slice(0, FOLDER_TILE_LIMIT));
  return (
    <Show when={props.entries.length}>
      <section class="folder-shelf">
        <div class="row">
          <Show when={!props.all} fallback={<h2>Folders</h2>}>
            <button class="text-button row" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
              <Show when={expanded()} fallback={<ChevronRight size={14} />}><ChevronDown size={14} /></Show>Folders
            </button>
          </Show>
          <span class="secondary">{props.entries.length}</span>
          <Show when={props.entries.length > FOLDER_TILE_LIMIT}>
            <button class="text-button row" onClick={() => { setExpanded(true); props.toggle(); }}>
              {props.all ? 'Back to files' : `Show all ${props.entries.length} folders`}<ChevronRight size={14} />
            </button>
          </Show>
        </div>
        <Show when={!props.all && expanded()}>
          <div class="folder-tiles">
            <For each={tiles()}>{(row) => (
              <div class="folder-tile" data-entry={row.entry.path}>
                <button type="button" title={row.entry.name} aria-label={row.entry.name} classList={{ selected: props.selected === row }}
                  onPointerEnter={() => props.prefetch(row)} onPointerLeave={props.cancelPrefetch}
                  onFocus={() => props.prefetch(row)} onBlur={props.cancelPrefetch} onClick={() => props.open(row)}>
                  <FolderArt name={row.entry.name} />
                  <span>{row.entry.name}<small>{formatDate(row.entry.modTime)}</small></span>
                </button>
                <button class="icon-button tile-details" aria-label={`Details for ${row.entry.name}`} title="Folder details" onClick={() => props.details(row)}>
                  <Info size={15} />
                </button>
              </div>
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
      <div class="row"><h2>All items</h2><span class="secondary">{props.entries.length}</span></div>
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
            <Show when={row.entry.isDir} fallback={<Dynamic component={entryIcons[row.type.kind]} size={48} data-kind={row.type.kind} />}><FolderArt name={row.entry.name} /></Show>
            <span>{row.entry.name}</span>
          </button>
        )}</For>
      </div>
    </section>
  );
}

function PdfArt() {
  return (
    <svg width="94" viewBox="0 0 94 116" aria-hidden="true">
      <path d="M18 5h42l25 25v71q0 8-8 8H18q-8 0-8-8V13q0-8 8-8" fill="var(--color-text)" />
      <path d="M60 5v18q0 7 7 7h18Z" fill="var(--color-text-secondary)" />
      <path d="M24 36h24M24 46h45M24 56h37" stroke="var(--color-text-muted)" stroke-width="4" stroke-linecap="round" />
      <rect x="2" y="69" width="58" height="26" rx="5" fill="currentColor" />
      <text x="31" y="87" text-anchor="middle" font-size="15" font-weight="750" fill="var(--color-background)">PDF</text>
    </svg>
  );
}

export function BrowserDetails(props: { ref: (element: HTMLElement) => void; row: IndexedEntry; remote: string; provider?: string; actions: FileActions; open: () => void }) {
  const entry = () => props.row.entry;
  return (
    <aside ref={props.ref} tabindex="-1" aria-label={`Details for ${entry().name}`} class="inspector file-details">
      <h2>{entry().isDir ? 'Folder' : 'File'} details</h2>
      <div class="file-art" data-kind={props.row.type.kind}>
        <Show when={props.row.type.kind === 'pdf'} fallback={
          <Show when={entry().isDir} fallback={<Dynamic component={entryIcons[props.row.type.kind]} size={70} strokeWidth={1.2} />}>
            <FolderArt name={entry().name} />
          </Show>
        }><PdfArt /></Show>
      </div>
      <div><h3 class="file-title selectable">{entry().name}</h3><small class="row secondary path selectable"><ProviderIcon type={props.provider ?? 'unknown'} />{props.remote}:{entry().path}</small></div>
      <div class="row">
        <Show when={entry().isDir}><button type="button" class="button primary" onClick={() => props.open()}><FolderOpen size={15} />Open</button></Show>
        <EntryActions {...props.actions} entry={entry()} />
      </div>
      <h3 class="file-information">Information</h3>
      <dl class="properties">
        <div><dt class="row"><File size={14} />Kind</dt><dd>{props.row.type.label}</dd></div>
        <Show when={!entry().isDir}><div><dt class="row"><HardDrive size={14} />Size</dt><dd>{formatBytes(entry().size)}</dd></div></Show>
        <div><dt class="row"><Calendar size={14} />Modified</dt><dd>{formatTime(entry().modTime)}</dd></div>
        <Show when={entry().mimeType}><div><dt class="row"><FileType size={14} />MIME type</dt><dd>{entry().mimeType}</dd></div></Show>
        <Show when={entry().tier}><div><dt>Tier</dt><dd>{entry().tier}</dd></div></Show>
      </dl>
      <Show when={!props.actions.nativeTransfers}>
        <div class="row secondary transfer-note"><Info size={16} />Uploads and downloads require the managed daemon.</div>
      </Show>
    </aside>
  );
}
