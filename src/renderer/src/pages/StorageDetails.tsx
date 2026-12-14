import { createMemo, Show, untrack } from 'solid-js';
import { Activity, Copy, FolderOpen, LockKeyhole, Pencil, Plus } from 'lucide-solid';
import { dependentsMessage, remoteDependents } from '@shared/remoteDependents';
import type { RemoteSummary } from '@shared/types';
import { DriveArt } from '../components/DriveArt';
import { MountButton } from '../components/MountLedger';
import { ProviderIcon } from '../components/ProviderIcon';
import { StorageQuota } from '../components/StorageSummary';
import { Confirm, Feedback, OptionsMenu } from '../components/ui';
import { daemonHostLabel } from '../lib/platform';
import { providerName } from '../lib/remotes';
import { useAction } from '../lib/actions';
import type { PageProps } from '../store';
import type { DrawerState, StorageRoute } from './Storage';

type DetailsProps = PageProps & {
  remote: RemoteSummary; provider: RemoteSummary; route?: StorageRoute;
  open: (drawer: DrawerState) => void; ref: (element: HTMLElement) => void;
};

function RemoteOptions(props: Pick<DetailsProps, 'store' | 'remote' | 'open'> & { test: () => void; busy: boolean }) {
  const blocker = createMemo(() => {
    const snapshot = props.store.snapshot();
    const settings = props.store.settings();
    const name = props.remote.name;
    return dependentsMessage(name, remoteDependents(name, { remotes: snapshot?.remotes ?? [], mounts: snapshot?.mounts ?? [],
      profiles: settings.mounts, jobs: settings.jobs, configId: snapshot?.daemon.configId ?? null }));
  });
  const label = () => props.remote.isCrypt ? 'Delete vault' : 'Delete';
  return <Show when={props.remote.source === 'file'} fallback={<span class="chip">Environment</span>}>
    <OptionsMenu label={props.remote.isCrypt ? 'Vault options' : 'Remote options'}>{(close) => <>
      <strong>{props.remote.name}</strong>
      <Show when={props.remote.isCrypt}>
        <button class="button quiet" disabled={props.busy} onClick={() => { close(); props.test(); }}><Activity size={15} />Test vault</button>
        <button class="button quiet" onClick={() => { close(); props.open({ kind: 'edit', remote: props.remote }); }}><Pencil size={15} />Edit vault</button>
        <button class="button quiet" onClick={() => { close(); props.open({ kind: 'crypt', template: props.remote }); }}><Copy size={15} />Use as template</button>
      </Show>
      <Show when={blocker()} fallback={
        <Confirm label={label()} question={`Delete ${props.remote.name} from rclone configuration?`} disabled={props.busy}
          action={() => window.api.deleteRemote(props.remote.name)} />
      }>{(reason) => <details class="delete-blocker"><summary class="danger-text">{label()}</summary>{reason()}</details>}</Show>
    </>}</OptionsMenu>
  </Show>;
}

export function StorageDetails(props: DetailsProps) {
  const action = useAction();
  const scope = () => props.store.daemonScope();
  const daemon = () => props.store.snapshot()?.daemon;
  const name = () => props.remote.name;
  const path = () => props.route?.remotePath ?? '';
  const spec = () => name() + ':' + path();
  const test = (remote: RemoteSummary) => void action.run(() => window.api.testRemote(remote.name), 'Connection passed.');
  const testVault = () => test(props.remote);
  const edit = () => props.open({ kind: 'edit', remote: props.provider });
  const browse = () => {
    props.store.setBrowserTarget({ remote: name(), path: path() });
    props.navigate('Browser');
  };
  return (
    <aside class="inspector storage-details" tabindex="-1" ref={props.ref} aria-label={`Details for ${name()}`}>
      <div class="ledger-heading"><h2>Storage details</h2>
        <RemoteOptions {...props} remote={props.provider} test={() => test(props.provider)} busy={action.pending()} />
      </div>
      <div class="row storage-identity">
        <span class="storage-logo"><ProviderIcon type={props.provider.type} size="lg" /></span>
        <div><h3>{props.provider.name}</h3><span class="secondary">{providerName(props.provider.type)}</span></div>
      </div>
      <div class="row storage-buttons">
        <button class="button" disabled={action.pending()} onClick={() => test(props.provider)}><Activity size={15} />Test connection</button>
        <Show when={props.provider.source === 'file'}><button class="button" onClick={edit}><Pencil size={15} />Edit</button></Show>
      </div>
      <StorageQuota remote={props.remote} title={providerName(props.provider.type)} />
      <section>
        <div class="ledger-heading">
          <h3>{props.remote.isCrypt ? 'Encrypted vault' : 'Direct access'}</h3>
          <Show when={props.remote.isCrypt && name() !== props.provider.name}>
            <Show when={props.remote.source === 'file'} fallback={
              <button class="text-button" disabled={action.pending()} onClick={testVault}>Test vault</button>
            }>
              <RemoteOptions {...props} test={testVault} busy={action.pending()} />
            </Show>
          </Show>
        </div>
        <Show when={props.route}>{(route) =>
          <div class="row mount-identity">
            <DriveArt mounted={route().active?.status === 'mounted'} encrypted={props.remote.isCrypt} />
            <div><h3>{route().name}</h3><small class="secondary path selectable">{route().path}</small></div>
            <Show when={route().profile || daemon()?.mode === 'managed'}><OptionsMenu label="Mount options">{(close) => <><strong>{route().name}</strong>
              <Show when={daemon()?.mode === 'attached'}><small>Path on {daemonHostLabel(daemon())}</small></Show>
              <Show when={route().active && daemon()?.mode === 'managed'}>
                <button class="button quiet" onClick={() => { close(); void action.run(() => untrack(() => window.api.revealMount(route().active!.id))); }}>Open folder</button>
              </Show>
              <Show when={route().profile}>{(profile) => <>
                <Show when={route().active}><button class="button quiet" disabled={!scope() || action.pending()} onClick={() => { close(); void action.run(
                  () => untrack(() => window.api.vfsRefresh(scope()!, name(), path())), 'VFS cache refreshed.'); }}>Refresh VFS cache</button></Show>
                <button class="button quiet" onClick={() => { close(); props.open({ kind: 'mount', remote: name(), profile: profile() }); }}><Pencil size={15} /> Edit mount profile</button>
                <Confirm label="Delete profile" question={route().active ? 'Delete the profile? The drive will stay mounted.' : 'Delete this mount profile?'}
                  action={() => window.api.deleteMountProfile(profile().id)} />
              </>}</Show>
            </>}</OptionsMenu></Show>
          </div>
        }</Show>
        <dl class="properties">
          <div><dt>Remote path</dt><dd class="path selectable">{spec()}</dd></div>
          <Show when={props.remote.isCrypt}><div><dt>Storage target</dt><dd class="path selectable">{props.remote.config.remote || 'Unavailable'}</dd></div></Show>
          <Show when={props.route?.profile}>{(profile) => <>
            <div><dt>VFS cache</dt><dd class="cache-mode">{profile().vfsCacheMode}</dd></div>
            <div><dt>Auto-mount</dt><dd>{profile().autoMount ? 'On' : 'Off'}</dd></div>
            <Show when={profile().readOnly}><div><dt>Access</dt><dd>Read-only</dd></div></Show>
          </>}</Show>
          <Show when={props.remote.isCrypt && props.remote.filenameEncryption}>
            <div><dt>File names</dt><dd class="cache-mode">{props.remote.filenameEncryption}</dd></div>
            <div><dt>Directory names</dt><dd>{props.remote.directoryNameEncryption ? 'Encrypted' : 'Visible'}</dd></div>
          </Show>
        </dl>
      </section>
      <Feedback action={action} />
      <div class="row storage-buttons mount-actions">
        <button class="button primary" title={`Browse ${spec()}`} onClick={browse}><FolderOpen size={15} />Browse</button>
        <Show when={props.route?.active?.id} fallback={<Show when={props.route?.profile}>{(profile) =>
          <MountButton store={props.store} profile={profile()} remoteAvailable action={action} label="Mount" />}</Show>}>{(id) =>
          <button class="button" disabled={!scope() || action.pending()} onClick={() => void action.run(
            () => untrack(() => window.api.unmount(scope()!, id())), 'Drive unmounted.')}>Unmount</button>}</Show>
      </div>
      <section class="row storage-buttons">
        <button class="button" onClick={() => props.open({ kind: 'mount', remote: name() })}><Plus size={15} />Add mount</button>
        <Show when={!props.provider.isCrypt}><button class="button" onClick={() => props.open({ kind: 'crypt', target: props.provider.name })}><LockKeyhole size={15} />Create vault</button></Show>
      </section>
    </aside>
  );
}
