import { createSignal, For, Show } from 'solid-js';
import { Activity, HardDrive, Plus, Server } from 'lucide-solid';
import { MountDrawer } from '../components/MountDrawer';
import { MountLedger, Prerequisites } from '../components/MountLedger';
import { RemoteDrawer } from '../components/RemoteDrawer';
import { ThroughputGraph } from '../components/ThroughputGraph';
import { StorageSummary } from '../components/StorageSummary';
import { SetupGuide } from '../components/SetupGuide';
import { Empty, Feedback, Progress, SectionHeader, sentenceCase, StatusDot } from '../components/ui';
import { formatBytes, formatSpeed, formatTime } from '../lib/format';
import { daemonSourceLabel } from '../lib/onboarding';
import { useAction } from '../lib/actions';
import type { PageProps } from '../store';

function Telemetry(props: PageProps) {
  const daemon = () => props.store.snapshot()?.daemon;
  const stats = () => props.store.snapshot()?.stats;
  const action = useAction();
  const busy = () => daemon()?.state === 'starting' || action.pending();
  const source = () => {
    const current = daemon();
    return current ? daemonSourceLabel(current) : 'rclone engine';
  };
  return (
    <div class="telemetry">
      <div class="telemetry-metrics">
        <div class="telemetry-unit">
          <Server size={19} />
          <div><strong class="row"><StatusDot state={daemon()?.state ?? 'stopped'} />rclone {daemon()?.state ?? 'stopped'}</strong>
            <span>{source()}</span></div>
        </div>
        <div class="telemetry-unit"><span class="chip">Bandwidth cap: {stats()?.bwLimit ?? 'off'}</span></div>
      </div>
      <div class="actions telemetry-actions">
        <Show when={daemon()?.state !== 'running' && daemon()?.mode !== 'attached'}>
          <button class="button" type="button" disabled={busy()} onClick={() => void action.run(window.api.startDaemon)}>Start</button>
        </Show>
        <Show when={daemon()?.state === 'running'}>
          <button class="button" type="button" disabled={busy()} onClick={() => void action.run(window.api.stopDaemon)}>Stop</button>
        </Show>
        <button class="button" type="button" disabled={busy()} onClick={() => void action.run(window.api.restartDaemon)}>
          {daemon()?.mode === 'attached' && daemon()?.state !== 'running' ? 'Reconnect' : 'Restart'}
        </button>
      </div>
      <Show when={daemon()?.error && !action.error()}>{(error) => <p class="banner error" role="alert">{error()}</p>}</Show>
      <Feedback action={action} />
    </div>
  );
}

export function Dashboard(props: PageProps) {
  const [drawer, setDrawer] = createSignal<'mount' | 'remote'>();
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const connected = () => props.store.snapshot()?.daemon.state === 'running';
  const transfers = () => props.store.snapshot()?.stats?.transferring ?? [];
  const runs = () => props.store.snapshot()?.jobRuns.slice(0, 3);
  return (
    <>
      <h1 class="visually-hidden">Dashboard</h1>
      <SetupGuide store={props.store} navigate={props.navigate} addRemote={() => setDrawer('remote')} addMount={() => setDrawer('mount')} />
      <MountLedger store={props.store} navigate={props.navigate} add={() => setDrawer('mount')} />
      <div class="dashboard-split">
        <ThroughputGraph store={props.store} />
        <section class="panel">
          <SectionHeader title="Transfer activity"><button type="button" class="text-button" onClick={() => props.navigate('Transfers')}>View transfers</button></SectionHeader>
          <For each={transfers()}>{(item) => (
            <div class="compact-ledger"><div class="row"><Activity size={15} /><strong class="path">{item.name}</strong></div>
              <span class="secondary numeric">{formatSpeed(item.speed)} / {formatBytes(item.bytes)} transferred</span>
              <Progress label={item.name} value={item.bytes} total={item.size} /></div>
          )}</For>
          <Show when={!transfers().length}><Empty>No active transfers.</Empty></Show>
        </section>
      </div>
      <Telemetry {...props} />
      <Prerequisites {...props} />
      <div class="dashboard-split">
        <section class="panel">
          <SectionHeader title="Remotes and storage">
            <button type="button" class="text-button" onClick={() => props.navigate('Storage')}>View storage</button>
          </SectionHeader>
          <For each={remotes().map(({ name }) => name)} fallback={
            <Show when={connected()} fallback={<Empty>Connect to rclone to see configured remotes.</Empty>}>
              <div class="empty-action">
                <span>{props.store.snapshot()?.stale.remotes ? 'Remote status is temporarily unavailable.' : 'No remotes connected yet.'}</span>
                <button type="button" class="button" onClick={() => setDrawer('remote')}><Plus size={14} /> Add remote</button>
              </div>
            </Show>
          }>{(name) => (
            <StorageSummary remote={remotes().find((remote) => remote.name === name)!} remotes={remotes()} />
          )}</For>
        </section>
        <section class="panel">
          <h3 class="ledger-subhead">Recent job runs</h3>
          <For each={runs()} fallback={<Empty>No job runs yet.</Empty>}>{(run) => (
            <div class="compact-ledger"><div class="row"><HardDrive size={15} /><strong>{props.store.settings().jobs.find(({ id }) => id === run.jobId)?.name ?? 'Deleted job'}</strong>
              <span class="chip">{sentenceCase(run.state)}</span></div><span class="secondary">{formatTime(run.startedAt)}</span></div>
          )}</For>
        </section>
      </div>
      <Show when={drawer() === 'mount'}><MountDrawer store={props.store} remotes={remotes()} cache={props.store.settings().daemon.defaultVfsCacheMode}
        daemon={props.store.snapshot()?.daemon} backendAvailable={props.store.snapshot()?.prereqs.mountBackend.available ?? false}
        close={() => setDrawer(undefined)} /></Show>
      <Show when={drawer() === 'remote'}><RemoteDrawer store={props.store} close={() => setDrawer(undefined)} /></Show>
    </>
  );
}
