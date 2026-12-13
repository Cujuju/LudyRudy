import { createEffect, createMemo, createSignal, For, Index, onCleanup, Show, untrack } from 'solid-js';
import { AppWindow, CircleAlert, CircleX, Clipboard, Clock, Info, Pause, Play, Terminal } from 'lucide-solid';
import type { LogLine } from '@shared/types';
import { Empty, Feedback, PageHeader, SearchField, Select, Segmented } from '../components/ui';
import { useAction } from '../lib/actions';
import { Dynamic } from 'solid-js/web';
import { appLocale } from '@shared/timeFormat';
import { LEVEL_NAMES, LOG_LEVELS, logTimeline, markerForEntry } from '../lib/logTimeline';
import { formatTime } from '../lib/format';
import type { PageProps } from '../store';

const LEVELS = ['all', ...LOG_LEVELS] as const;
const SOURCES = [{ value: 'all', label: 'All sources' }, { value: 'rclone', label: 'rclone' }, { value: 'app', label: 'App' }] as const;

function Level(props: { level: LogLine['level'] }) {
  const icons = { info: Info, warn: CircleAlert, error: CircleX };
  const icon = () => icons[props.level];
  return <><Dynamic component={icon()} size={13} />{LEVEL_NAMES[props.level]}</>;
}

export function Logs(props: PageProps) {
  const [level, setLevel] = createSignal<typeof LEVELS[number]>('all');
  const [source, setSource] = createSignal<typeof SOURCES[number]['value']>('all');
  const [search, setSearch] = createSignal('');
  const [paused, setPaused] = createSignal<LogLine[]>();
  const [cleared, setCleared] = createSignal<LogLine>();
  const action = useAction();
  const lines = () => paused() ?? props.store.logs();
  const visible = createMemo(() => {
    const all = lines();
    const index = all.indexOf(cleared()!);
    const remaining = index < 0 ? all : all.slice(0, index);
    return remaining.filter((line) => (level() === 'all' || level() === line.level) &&
      (source() === 'all' || source() === line.source) && line.message.toLowerCase().includes(search().toLowerCase()));
  });
  const clock = new Intl.DateTimeFormat(appLocale(), { timeStyle: 'medium' });
  const time = (ts: string) => Number.isFinite(Date.parse(ts)) ? clock.format(Date.parse(ts)) : '—';
  const [selected, setSelected] = createSignal<LogLine>();
  let chart!: HTMLElement;
  let focusedEntry: LogLine | undefined;
  const timeline = createMemo(() => ({
    ...logTimeline(visible()),
    // Capture focus before Solid reuses or removes the old marker buttons.
    anchor: chart?.contains(document.activeElement) ? focusedEntry : undefined,
  }));
  createEffect(() => {
    const { lanes, anchor } = timeline();
    if (!anchor) return;
    const marker = markerForEntry(lanes, anchor);
    const button = marker && chart.querySelectorAll<HTMLButtonElement>(`[data-level="${marker.level}"] .log-marker`)[marker.index];
    (button ?? chart).focus({ preventScroll: true });
    focusedEntry = marker?.entry;
  });
  const rows = new Map<LogLine, HTMLElement>();
  function jump(entries: LogLine[]) {
    const anchor = focusedEntry && entries.includes(focusedEntry) ? focusedEntry : entries[0];
    if (!anchor) return;
    const next = anchor === selected() ? entries[(entries.indexOf(anchor) + 1) % entries.length]! : anchor;
    focusedEntry = next;
    setSelected(next);
    rows.get(next)?.scrollIntoView({ block: 'nearest' });
  }
  return (
    <div class="logs-layout">
      <PageHeader title="Logs">
        <span class="chip" classList={{ positive: !paused() }}>{paused() ? 'Paused' : 'Live'}</span>
        <div class="actions">
          <button type="button" class="button" onClick={() => setPaused(paused() ? undefined : props.store.logs())}>
            <Show when={paused()} fallback={<><Pause size={14} /> Pause</>}><Play size={14} /> Resume</Show>
          </button>
          <button type="button" class="button" disabled={!visible().length || action.pending()} onClick={() => void action.run(
            () => untrack(() => navigator.clipboard.writeText(visible().map((line) => `${line.ts}\t${line.level}\t${line.source}\t${line.message}`).join('\n'))), 'Visible logs copied.')}>
            <Clipboard size={14} /> Copy visible
          </button>
          <button type="button" class="button quiet" disabled={!visible().length} onClick={() => setCleared(lines()[0])}>Clear view</button>
        </div>
      </PageHeader>
      <section ref={chart} tabindex="-1" class="panel log-timeline" aria-label="Event timeline">
        <Index each={timeline().lanes}>{(lane) => (
          <div data-level={lane().level}>
            <div class="row log-level"><Level level={lane().level} /><b>{lane().count}</b></div>
            <div class="log-track">
              <Index each={lane().markers}>{(marker) => (
                <button type="button" class="log-marker" style={{ left: `${marker().position * 100}%` }}
                  data-cluster={marker().entries.length > 1} aria-pressed={marker().entries.includes(selected()!)}
                  aria-label={`Jump to ${lane().level} event`} title={`${LEVEL_NAMES[lane().level]} · ${time(marker().entries[0]!.ts)} · ${marker().entries.length} event(s)`}
                  onFocus={() => { focusedEntry = marker().entries[0]; }}
                  onClick={() => jump(marker().entries)} />
              )}</Index>
            </div>
          </div>
        )}</Index>
        <div><div class="log-ticks"><For each={timeline().ticks}>{(tick) => <span>{clock.format(tick)}</span>}</For></div></div>
      </section>
      <div class="log-toolbar">
        <Segmented label="Log level" options={LEVELS} value={level()} onChange={setLevel} />
        <Select label="Source" value={source()} options={SOURCES} onChange={setSource} />
        <SearchField label="Search logs" value={search()} onInput={setSearch} />
      </div>
      <Feedback action={action} />
      <section class="log-view selectable" aria-label="Recent log entries" tabindex="0">
        <div class="log-line log-heading"><span>Time ↓</span><span>Level</span><span>Source</span><span>Message</span></div>
        <For each={visible()} fallback={<Empty>No log entries in this view.</Empty>}>{(line) => {
          onCleanup(() => rows.delete(line));
          return (
            <div class="log-line" data-level={line.level} classList={{ selected: selected() === line }}
              ref={(node) => { rows.set(line, node); }} onClick={() => setSelected(line)}>
              <time class="secondary" dateTime={line.ts} title={formatTime(line.ts)}>{time(line.ts)}</time>
              <span class="row log-level"><Level level={line.level} /></span>
              <span class="row secondary"><Show when={line.source === 'app'} fallback={<><Terminal size={14} /> rclone</>}><AppWindow size={14} /> App</Show></span>
              <span>{line.message}</span>
            </div>
          );
        }}</For>
      </section>
      <footer class="row secondary"><Clock size={14} />{visible().length} {visible().length === 1 ? 'entry' : 'entries'}
        <Show when={selected() && visible().includes(selected()!)}> · {formatTime(selected()!.ts)}</Show>
      </footer>
    </div>
  );
}
