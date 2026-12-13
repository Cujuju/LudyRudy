import { createMemo, createResource, createSignal, createUniqueId, For, Index, Show, untrack } from 'solid-js';
import { Gauge, Plus, RotateCcw } from 'lucide-solid';
import type { DaemonScope, SyncJob, SyncJobRun } from '@shared/types';
import { ThroughputGraph } from '../components/ThroughputGraph';
import { JobDrawer } from '../components/JobDrawer';
import { Confirm, Empty, Feedback, OptionsMenu, PageHeader, Progress, SectionHeader, Segmented, sentenceCase } from '../components/ui';
import { errorMessage, useAction } from '../lib/actions';
import { formatBytes, formatDuration, formatSpeed, formatTime } from '../lib/format';
import type { PageProps } from '../store';

const BYTES_PER_MIB = 1024 ** 2;
const PRESET_RATES = { off: -1, '5M': 5 * BYTES_PER_MIB, '25M': 25 * BYTES_PER_MIB, '100M': 100 * BYTES_PER_MIB };
const BANDWIDTH_PRESETS = Object.keys(PRESET_RATES) as (keyof typeof PRESET_RATES)[];

function Bandwidth(props: PageProps) {
  const stats = () => props.store.snapshot()?.stats;
  const action = useAction();
  const editorId = createUniqueId();
  let editor!: HTMLFormElement;
  const [rate, setRate] = createSignal('');
  const limit = (value: string) => window.api.bandwidthLimit(value);
  const bandwidth = () => stats()?.bwLimit ?? '';
  const preset = createMemo(() => {
    const current = stats();
    if (!current) return undefined;
    const { bwLimitTx, bwLimitRx } = current;
    if (bwLimitTx !== undefined && bwLimitRx !== undefined) {
      return BANDWIDTH_PRESETS.find((key) => PRESET_RATES[key] === bwLimitTx && PRESET_RATES[key] === bwLimitRx);
    }
    return BANDWIDTH_PRESETS.find((key) => key === bandwidth() || (key !== 'off' && `${key}i` === bandwidth()));
  });
  return (
    <>
      <div class="bandwidth-controls">
        <div class="row"><Gauge size={17} /> <strong>Bandwidth limit</strong>
          <Show when={!preset()}><span class="chip">{bandwidth() || 'Unavailable'}</span></Show>
        </div>
        <Segmented label="Bandwidth presets" options={BANDWIDTH_PRESETS} value={preset() ?? ''} disabled={!stats() || action.pending()}
          onChange={(value) => void action.run(() => limit(value))} />
        <button type="button" class="button" popovertarget={editorId} disabled={!stats() || action.pending()}
          onClick={() => setRate(preset() === 'off' ? '' : bandwidth())}>Custom</button>
        <form ref={editor} id={editorId} popover="auto" class="bandwidth-editor" onSubmit={(event) => {
          event.preventDefault();
          const value = rate().trim();
          if (value) void action.run(async () => { await limit(value); editor.hidePopover(); });
        }}>
          <label class="field">Custom bandwidth limit
            <input autofocus placeholder="10M" aria-describedby={editorId + '-hint'} value={rate()} onInput={(event) => setRate(event.currentTarget.value)} />
          </label>
          <small id={editorId + '-hint'} class="secondary">For example, 10M limits transfers to 10 MiB/s.</small>
          <button type="submit" class="button primary" disabled={!stats() || !rate().trim() || action.pending()}>Apply limit</button>
        </form>
      </div>
      <Feedback action={action} />
    </>
  );
}

function RunBadge(props: { run: SyncJobRun }) {
  return <span class="chip" classList={{ positive: props.run.state === 'finished', 'danger-text': props.run.state === 'failed', encrypted: props.run.state === 'running' }}>
    {sentenceCase(props.run.state)}{props.run.dryRun ? ' (dry run)' : ''}
  </span>;
}

function JobRow(props: PageProps & { job: SyncJob; onEdit: () => void }) {
  const action = useAction();
  const latest = () => props.store.snapshot()?.jobRuns.find((run) => run.jobId === props.job.id);
  const running = () => {
    const run = latest();
    return run?.finishedAt === null ? run : undefined;
  };
  const daemon = () => props.store.snapshot()?.daemon;
  const scope = () => props.store.daemonScope();
  const needsBinding = () => props.job.configId === null || props.job.configId !== daemon()?.configId;
  const disabled = () => !scope() || !props.job.enabled || action.pending() || daemon()?.state !== 'running';
  let row!: HTMLElement;
  const bind = async (scope: DaemonScope) => {
    const hadFocus = row.contains(document.activeElement);
    await window.api.bindProfile(scope, 'job', props.job.id);
    if (hadFocus && document.activeElement === document.body) row.focus({ preventScroll: true });
  };
  const run = (scope: DaemonScope, dryRun: boolean) => window.api.runJob(scope, props.job.id, { dryRun });
  return (
    <article ref={row} tabIndex={-1} class="ledger-row">
      <div class="ledger-heading">
        <div class="row"><strong>{props.job.name}</strong><span class="chip">{sentenceCase(props.job.mode)}</span>
          <Show when={!props.job.enabled}><span class="chip">Disabled</span></Show></div>
        <OptionsMenu label={`Options for ${props.job.name}`}>{(close) => <>
          <button type="button" class="button quiet" disabled={!!running() || action.pending()} onClick={() => { close(); props.onEdit(); }}>Edit</button>
          <Confirm label="Delete job" question="Delete this saved job?" disabled={!!running() || action.pending()}
            action={() => window.api.deleteJob(props.job.id)} />
        </>}</OptionsMenu>
        <Show when={latest()} fallback={<span class="secondary">Never run</span>}>{(item) => <RunBadge run={item()} />}</Show>
      </div>
      <div class="job-route">
        <div><span>Source</span><strong class="path selectable">{props.job.source}</strong></div>
        <div><span>Destination</span><strong class="path selectable">{props.job.destination}</strong></div>
      </div>
      <Show when={needsBinding()}><small class="secondary">{props.job.configId === null
        ? 'Not bound to a configuration' : 'Saved for another rclone configuration'}</small></Show>
      <div class="actions job-actions">
        <Show when={running()} fallback={
          <Show when={needsBinding()} fallback={
            <>
              <button type="button" class="button" disabled={disabled()} onClick={() => void action.run(() => untrack(() => run(scope()!, true)))}>Run dry run</button>
              <Show when={props.job.mode === 'sync'} fallback={<button type="button" class="button" disabled={disabled()}
                onClick={() => void action.run(() => untrack(() => run(scope()!, false)))}>Run now</button>}>
                <For each={[scope()]}>{(target) => <Confirm label="Run now"
                  question="Run this sync? It can delete files from the destination." disabled={disabled()} action={() => run(target!, false)} />}</For>
              </Show>
            </>
          }>
            <For each={[scope()]}>{(target) => <Show when={props.job.configId !== null} fallback={
              <button type="button" class="button" disabled={action.pending() || !target?.configId}
                onClick={() => void action.run(() => untrack(() => bind(target!)))}>Bind to this configuration</button>
            }>
              <Confirm label="Bind to this configuration"
                question="Move this job to the current rclone configuration?"
                disabled={action.pending() || !target?.configId} action={() => bind(target!)} />
            </Show>}</For>
          </Show>
        }>{(item) => <button type="button" class="button" disabled={action.pending() || !scope() || daemon()?.state !== 'running'}
          onClick={() => void action.run(() => untrack(() => window.api.stopJob(scope()!, item().runId)))}>Stop</button>}</Show>
        <span class="secondary">{props.job.excludes.length} {props.job.excludes.length === 1 ? 'exclude' : 'excludes'}{props.job.dryRunDefault ? ' / Dry run by default' : ''}</span>
      </div>
      <Feedback action={action} />
    </article>
  );
}

function CompletedTransfers(props: PageProps) {
  const stats = () => props.store.snapshot()?.stats;
  const available = (target?: { remote: string; path: string } | null) =>
    target && props.store.snapshot()?.remotes.some(({ name }) => name === target.remote) ? target : null;
  const completedSource = createMemo(() => stats() ? `${stats()?.transfers}:${stats()?.checks}:${stats()?.errors}` : false);
  const [completed, { refetch }] = createResource(completedSource, async () => {
    try {
      return { items: await window.api.completedTransfers(), error: '' };
    } catch (cause) {
      return { items: [], error: errorMessage(cause) };
    }
  });
  return (
    <>
      <Show when={completed()?.error}>{(error) => <div class="banner error" role="alert">{error()} <button type="button" class="button" disabled={completed.loading} onClick={() => void refetch()}>Retry</button></div>}</Show>
      <For each={completed()?.items} fallback={<Empty>{completed.loading ? 'Loading history…' : 'No completed transfers.'}</Empty>}>{(item) => (
        <article class="compact-ledger">
          <div class="ledger-heading">
            <strong class="path"><Show when={available(item.source?.target)} fallback={item.name}>{(target) =>
              <button class="text-button path" title="Find source file in Browser" onClick={() => {
                const parts = target().path.split('/');
                const filename = parts.pop();
                props.store.setBrowserTarget({ remote: target().remote, path: parts.join('/'), filename });
                props.navigate('Browser');
              }}>{item.name}</button>
            }</Show></strong>
            <span class={item.failed ? 'danger-text' : 'secondary'}>{item.failed ? 'Failed' : item.checked ? 'Checked' : 'Transferred'}</span>
          </div>
          <dl class="transfer-route">
            <dt>From</dt><dd>{item.source?.display || 'Unrecorded'}<Show when={item.source?.currentMount}>{(point) => <> · Current mount {point()}</>}</Show></dd>
            <dt>To</dt><dd><Show when={available(item.destination?.target)} fallback={item.destination?.display || 'Unrecorded'}>{(target) =>
              <button class="text-button path" title="Browse destination folder" onClick={() => {
                props.store.setBrowserTarget(target());
                props.navigate('Browser');
              }}>{item.destination?.display}</button>
            }</Show><Show when={item.destination?.currentMount}>{(point) => <> · Current mount {point()}</>}</Show></dd>
          </dl>
          <span class="secondary numeric">{formatBytes(item.bytes)} of {formatBytes(item.size)} · {formatDuration((Date.parse(item.completedAt) - Date.parse(item.startedAt)) / 1000)} · {formatTime(item.completedAt)}</span>
        </article>
      )}</For>
    </>
  );
}

const HISTORY = ['Completed transfers', 'Recent job runs'] as const;

export function Transfers(props: PageProps) {
  const [history, setHistory] = createSignal<typeof HISTORY[number]>(HISTORY[0]);
  const reset = useAction();
  const [drawer, setDrawer] = createSignal<SyncJob | 'new'>();
  const stats = () => props.store.snapshot()?.stats;
  const jobs = () => props.store.settings().jobs;
  const historySession = createMemo(() => {
    const daemon = props.store.snapshot()?.daemon;
    return daemon?.state === 'running' && stats() ? JSON.stringify([daemon.endpoint, daemon.pid]) : false;
  });

  return (
    <>
      <div class="workspace">
        <div class="work-column">
          <PageHeader title="Transfers"><Bandwidth {...props} /></PageHeader>
          <ThroughputGraph store={props.store} />
          <section class="panel">
            <SectionHeader title="Active transfers"><span class="chip numeric">{stats()?.transferring.length ?? 0} active · {stats()?.errors ?? '—'} errors</span></SectionHeader>
            <Index each={stats()?.transferring} fallback={<Empty>No active transfers.</Empty>}>{(item) => (
              <article class="ledger-row transfer-row">
                <div class="ledger-heading"><strong class="path selectable">{item().name}</strong><span class="numeric">{formatSpeed(item().speed)}</span></div>
                <Progress label={item().name} value={item().bytes} total={item().size} />
                <div class="ledger-heading secondary numeric"><span>{formatBytes(item().bytes)} of {formatBytes(item().size)}</span><span>ETA {formatDuration(item().eta)}</span></div>
              </article>
            )}</Index>
          </section>
          <div class="ledger-heading">
            <Segmented label="Transfer history" options={HISTORY} value={history()} onChange={setHistory} />
            <button type="button" class="button quiet" disabled={!stats() || reset.pending()} onClick={() => void reset.run(window.api.resetStats, 'Transfer stats reset.')}>
              <RotateCcw size={14} /> Reset stats
            </button>
          </div>
          <Feedback action={reset} />
          <section class="panel">
            <Show when={history() === HISTORY[0]}>
              <Show when={historySession()} keyed fallback={<Empty>Connect to rclone to view completed transfers.</Empty>}>
                <CompletedTransfers {...props} />
              </Show>
            </Show>
            <Show when={history() === HISTORY[1]}>
              <For each={props.store.snapshot()?.jobRuns} fallback={<Empty>No job runs yet.</Empty>}>{(run) => (
                <div class="compact-ledger">
                  <div class="ledger-heading"><strong>{jobs().find((job) => job.id === run.jobId)?.name ?? 'Deleted job'}</strong><RunBadge run={run} /></div>
                  <span class="secondary">{formatTime(run.finishedAt ?? run.startedAt)}</span>
                  <Show when={run.error}><span class="danger-text">{run.error}</span></Show>
                </div>
              )}</For>
            </Show>
          </section>
        </div>
        <section class="inspector job-list">
          <SectionHeader title="Sync and copy jobs">
            <button type="button" class="button primary" onClick={() => setDrawer('new')}><Plus size={15} /> New job</button>
          </SectionHeader>
          <For each={jobs().map(({ id }) => id)} fallback={<Empty>No saved jobs.</Empty>}>{(id) => (
            <JobRow store={props.store} navigate={props.navigate} job={jobs().find((job) => job.id === id)!}
              onEdit={() => setDrawer(jobs().find((job) => job.id === id))} />
          )}</For>
        </section>
      </div>
      <Show when={drawer()} keyed>{(job) => <JobDrawer job={job === 'new' ? undefined : job}
        attached={props.store.snapshot()?.daemon.mode !== 'managed'} scope={props.store.daemonScope()} close={() => setDrawer(undefined)} />}</Show>
    </>
  );
}
