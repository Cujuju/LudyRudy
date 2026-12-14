import { createSignal, For, Show } from 'solid-js';
import { Activity, HardDrive, Plus } from 'lucide-solid';
import { MountDrawer } from '../components/MountDrawer';
import { MountLedger, Prerequisites } from '../components/MountLedger';
import { RemoteDrawer } from '../components/RemoteDrawer';
import { ThroughputGraph } from '../components/ThroughputGraph';
import { StorageSummary } from '../components/StorageSummary';
import { SetupGuide } from '../components/SetupGuide';
import { Empty, Progress, SectionHeader, sentenceCase } from '../components/ui';
import { formatBytes, formatSpeed, formatTime } from '../lib/format';
import type { PageProps } from '../store';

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
        <ThroughputGraph store={props.store} showLimit />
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
      <Prerequisites {...props} />
      <div class="dashboard-split dashboard-history">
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
          <SectionHeader title="Recent job runs" />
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
