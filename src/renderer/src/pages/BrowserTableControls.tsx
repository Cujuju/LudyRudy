import { createSignal, For, Match, Show, Switch } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import AnchoredPopover from '@cujuju/solidjs-anchored-popover';
import { GlassMenu } from '@cujuju/solidjs-glass-menu';
import {
  Download, File, FileArchive, FileCode, FileImage, FileMusic, FileSpreadsheet, FileText,
  FileVideoCamera, Folder, Info, Pencil, Presentation, Columns3, Trash2,
} from 'lucide-solid';
import type { RemoteEntry } from '@shared/types';
import { BROWSER_COLUMNS, type BrowserColumnDef, type BrowserColumnKey, type FileKind, type IndexedEntry } from '../lib/fileTypes';
import { formatBytes, formatDate, formatTime } from '../lib/format';

export const entryIcons: Record<FileKind, typeof File> = {
  folder: Folder, image: FileImage, video: FileVideoCamera, audio: FileMusic, spreadsheet: FileSpreadsheet,
  presentation: Presentation, code: FileCode, archive: FileArchive, pdf: FileText, document: FileText, text: FileText,
  file: File,
};

function EntryCell(props: { col: BrowserColumnKey; entry: RemoteEntry; typeLabel: string }) {
  return (
    <Switch>
      <Match when={props.col === 'type'}><td class="secondary nowrap" title={props.typeLabel}>{props.typeLabel}</td></Match>
      <Match when={props.col === 'size'}><td class="secondary numeric nowrap" title={props.entry.isDir ? undefined : formatBytes(props.entry.size)}>{props.entry.isDir ? '—' : formatBytes(props.entry.size)}</td></Match>
      <Match when={props.col === 'modTime'}><td class="secondary numeric nowrap" title={formatTime(props.entry.modTime)}>{formatDate(props.entry.modTime)}</td></Match>
      <Match when={props.col === 'mimeType'}><td class="secondary path nowrap" title={props.entry.mimeType}>{props.entry.mimeType || '—'}</td></Match>
      <Match when={props.col === 'id'}><td class="secondary path nowrap" title={props.entry.id}>{props.entry.id || '—'}</td></Match>
      <Match when={props.col === 'tier'}><td class="secondary nowrap" title={props.entry.tier}>{props.entry.tier || '—'}</td></Match>
      <Match when={props.col === 'encrypted'}><td class="secondary path nowrap" title={props.entry.encrypted}>{props.entry.encrypted || '—'}</td></Match>
    </Switch>
  );
}

export interface FileActions {
  nativeTransfers: boolean; pending: boolean; writable: boolean;
  download: () => void; rename: () => void; remove: () => void;
}

export function EntryActions(props: FileActions & { entry: RemoteEntry }) {
  return (
    <div class="actions">
      <Show when={!props.entry.isDir}>
        <button type="button" class="button primary" aria-label="Download"
          disabled={!props.writable || !props.nativeTransfers || props.pending}
          title={props.nativeTransfers ? 'Download' : 'File downloads require the managed daemon.'}
          onClick={() => props.download()}>
          <Download size={15} aria-hidden="true" />Download
        </button>
      </Show>
      <button type="button" class="icon-button" aria-label="Rename or move" title="Rename or move" disabled={!props.writable} onClick={() => props.rename()}>
        <Pencil size={15} aria-hidden="true" />
      </button>
      <button type="button" class="icon-button danger-text" aria-label="Delete" title="Delete" disabled={!props.writable} onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        props.remove();
      }}><Trash2 size={15} aria-hidden="true" /></button>
    </div>
  );
}

export function BrowserEntryCells(props: {
  row: IndexedEntry; columns: readonly BrowserColumnDef[]; tabIndex: () => number;
  focusDetails: () => void;
  open: () => void; prefetch: () => void; cancelPrefetch: () => void;
}) {
  const entry = () => props.row.entry;
  const kind = () => props.row.type.kind;
  const name = () => <><Dynamic component={entryIcons[kind()]} size={16} class="entry-icon"
    data-kind={kind()} aria-hidden="true" /><span class="entry-name" title={entry().name}>{entry().name}</span></>;
  return (
    <>
      <td>
        <Show when={entry().isDir} fallback={<button type="button" class="row file-name" tabIndex={props.tabIndex()} onClick={() => props.focusDetails()}>{name()}</button>}>
          <div class="row"><button type="button" class="text-button row" tabIndex={props.tabIndex()} onClick={() => props.open()}
            onPointerEnter={() => props.prefetch()} onPointerLeave={() => props.cancelPrefetch()}
            onFocus={() => props.prefetch()} onBlur={() => props.cancelPrefetch()}>{name()}</button>
          <button class="icon-button" tabIndex={props.tabIndex()} aria-label="Folder details" onClick={() => props.focusDetails()}><Info size={15} /></button></div>
        </Show>
      </td>
      <For each={props.columns}>{(col) => <EntryCell col={col.key} entry={entry()} typeLabel={props.row.type.label} />}</For>
    </>
  );
}

export function ColumnPicker(props: { visible: readonly BrowserColumnKey[]; onToggle: (key: BrowserColumnKey) => void; onReset: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  return (
    <>
      <button ref={setAnchor} type="button" class="row text-button column-picker-trigger" aria-label="Configure columns" title="Configure columns" aria-haspopup="dialog" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
        <Columns3 size={15} aria-hidden="true" />Columns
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
