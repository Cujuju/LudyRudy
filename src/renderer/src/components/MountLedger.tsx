import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { Activity, FolderOpen, ExternalLink, ArrowLeftRight, LockKeyhole, Plus, RefreshCw } from 'lucide-solid';
import type { ActiveMount, DaemonScope, MountProfile } from '@shared/types';
import { mountTypeAvailable, NFS_MOUNT } from '@shared/mountCapabilities';
import type { PageProps } from '../store';
import { useAction } from '../lib/actions';
import { formatSpeed } from '../lib/format';
import { needsLocalRclone } from '../lib/onboarding';
import { daemonHostLabel } from '../lib/platform';
import { Confirm, Empty, Feedback, OptionsMenu, SectionHeader } from './ui';
import { providerName, storageProvider } from '../lib/remotes';
import { DriveArt, HostArt } from './DriveArt';
import { ProviderIcon } from './ProviderIcon';
import { VolumeConduit } from './VolumeConduit';

type MountProps = PageProps & { detailed?: boolean; edit?: (profile: MountProfile) => void; add: () => void };

function parseSpec(value: string | null | undefined): { remote: string; path: string } | null {
  if (!value) return null;
  const colon = value.indexOf(':');
  if (colon <= 0) return null;
  return { remote: value.slice(0, colon), path: value.slice(colon + 1).replace(/^\/+|\/+$/g, '') };
}

export function matchesMount(transferFs: string | null | undefined, mountSpec: string): boolean {
  const transfer = parseSpec(transferFs);
  const mount = parseSpec(mountSpec);
  if (!transfer || !mount || transfer.remote !== mount.remote) return false;
  return !mount.path || transfer.path === mount.path || transfer.path.startsWith(`${mount.path}/`);
}

export function Prerequisites(props: PageProps & { mountingOnly?: boolean }) {
  const action = useAction();
  const prereqs = () => props.store.snapshot()?.prereqs;
  const backend = () => prereqs()?.mountBackend;
  const daemon = () => props.store.snapshot()?.daemon;
  const builtInNfs = () => daemon()?.mode === 'managed' && mountTypeAvailable(daemon(), false, NFS_MOUNT);
  const checksRclone = () => !props.mountingOnly && needsLocalRclone(daemon());
  const binaryMissing = () => checksRclone() && prereqs()?.rcloneInstalled === false;
  const backendMissing = () => backend()?.available === false && !builtInNfs();
  return (
    <Show when={prereqs() && (binaryMissing() || prereqs()?.platform !== 'win32' || !backend()?.available)}>
      <div class="prerequisites" classList={{ warning: binaryMissing() || backendMissing() }}>
        <div>
          <strong>{binaryMissing() || backendMissing() ? 'Local setup' : 'Local prerequisites ready'}</strong>
          <p class="secondary">{[
            checksRclone() && (binaryMissing() ? 'rclone binary missing' : 'rclone installed'),
            backend()?.available ? prereqs()?.platform !== 'win32' && `${backend()?.name} detected`
              : builtInNfs() ? 'Built-in NFS is available in the mount profile' : `${backend()?.name} missing`,
          ].filter(Boolean).join('. ')}.</p>
        </div>
        <div class="actions">
          <Show when={backendMissing() && backend()?.installUrl}><button type="button" class="button" disabled={action.pending()}
            onClick={() => void action.run(() => untrack(() => window.api.openExternal(backend()!.installUrl)))}>Install {backend()?.name} <ExternalLink size={13} /></button></Show>
          <Show when={binaryMissing() || backendMissing()}><button type="button" class="button" onClick={() => props.navigate('Settings')}>Settings</button></Show>
        </div>
        <Feedback action={action} />
      </div>
    </Show>
  );
}

export function MountButton(props: Pick<PageProps, 'store'> & { profile: MountProfile; remoteAvailable: boolean; action: ReturnType<typeof useAction>; label?: string }) {
  const scope = () => props.store.daemonScope();
  const daemon = () => props.store.snapshot()?.daemon;
  const canMount = () => !!scope() && daemon()?.state === 'running' && !!daemon()?.hostPlatform && props.remoteAvailable
    && mountTypeAvailable(daemon(), props.store.snapshot()?.prereqs.mountBackend.available ?? false, props.profile.mountType);
  return <button type="button" class="button" disabled={props.action.pending() || !canMount()}
    onClick={() => void props.action.run(() => untrack(() => window.api.mountProfile(scope()!, props.profile.id)))}>{props.label ?? 'Mount drive'}</button>;
}

type MountRowProps = Omit<MountProps, 'add'> & { profile?: MountProfile; external?: ActiveMount };

function mountInfo(props: MountRowProps) {
  const mount = () => props.external ?? props.store.snapshot()?.mounts.find(({ profileId }) => profileId === props.profile?.id);
  const path = () => mount()?.mountPoint ?? props.profile?.mountPoint ?? '';
  const spec = () => mount()?.fs ?? `${props.profile?.remote}:${props.profile?.remotePath}`;
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const remote = () => remotes().find(({ name }) => name === (props.profile?.remote ?? spec().split(':')[0]));
  const activeTransfers = () => (props.store.snapshot()?.stats?.transferring ?? []).filter(
    (item) => matchesMount(item.srcFs, spec()) || matchesMount(item.dstFs, spec()),
  );
  const transferSpeed = () => activeTransfers().reduce((sum, item) => sum + item.speed, 0);
  const daemon = () => props.store.snapshot()?.daemon;
  return { mount, path, spec, remotes, remote, activeTransfers, transferSpeed, daemon };
}

function DriveRoute(props: MountRowProps & { selected: boolean; select: () => void }) {
  const { mount, path, spec, remotes, remote, activeTransfers, transferSpeed } = mountInfo(props);
  const provider = () => storageProvider(remote(), remotes());
  return (
    <button class="drive-route" type="button" aria-label={props.profile?.name ?? path()} aria-pressed={props.selected} onClick={() => props.select()}>
      <span class="drive-node" title={path()}>
        <DriveArt encrypted={remote()?.isCrypt} mounted={mount()?.status === 'mounted'} />
        <span><b>{props.profile?.name ?? path()}</b>
          <small>{mount()?.status ?? 'Saved'}{props.profile ? ` · ${props.profile.vfsCacheMode}` : ''}</small>
        </span>
      </span>
      <span class="drive-link">
        <span class="chip" classList={{ encrypted: !!remote()?.isCrypt }}>
          <Show when={remote()?.isCrypt} fallback={<><ArrowLeftRight size={13} />Direct</>}><LockKeyhole size={13} />Encrypted</Show>
        </span>
        <small>{activeTransfers().length ? formatSpeed(transferSpeed()) : mount() ? 'Idle' : 'Offline'}</small>
      </span>
      <span class="drive-node">
        <ProviderIcon type={provider()} />
        <span><b>{remote()?.isCrypt ? remote()?.config.remote || spec() : spec()}</b><small>{remote() ? providerName(provider()) : 'Unavailable'}</small></span>
      </span>
    </button>
  );
}

export function MountRow(props: MountRowProps) {
  const action = useAction();
  const { mount, path, spec, remotes, remote, activeTransfers, transferSpeed, daemon } = mountInfo(props);
  const scope = () => props.store.daemonScope();
  const needsBinding = () => !!props.profile && (props.profile.configId === null || props.profile.configId !== daemon()?.configId);
  // Only claim absence once the remote list is known to be complete.
  const remoteMissing = () => !!props.profile && !needsBinding() && !remote() && daemon()?.state === 'running' && !props.store.snapshot()?.stale.remotes;
  let row!: HTMLElement;
  const bind = async (scope: DaemonScope) => {
    const hadFocus = row.contains(document.activeElement);
    const id = props.profile!.id;
    await window.api.bindProfile(scope, 'mount', id);
    if (hadFocus && document.activeElement === document.body) {
      const target = row.isConnected ? row : document.querySelector<HTMLElement>(`[data-mount="${CSS.escape(id)}"]`);
      target?.focus({ preventScroll: true });
    }
  };
  const mountAction = () => <Show when={mount()} fallback={
    <Show when={needsBinding()} fallback={<Show when={props.profile}>{(profile) => <MountButton store={props.store} profile={profile()} remoteAvailable={!!remote()} label="Mount" action={action} />}</Show>}>
      <For each={[scope()]}>{(target) => <Show when={props.profile?.configId !== null} fallback={
        <button type="button" class="button" disabled={action.pending() || !target?.configId}
          onClick={() => void action.run(() => untrack(() => bind(target!)))}>Bind to this configuration</button>
      }>
        <Confirm label="Bind to this configuration"
          question="Move this mount to the current rclone configuration?"
          disabled={action.pending() || !target?.configId} action={() => bind(target!)} />
      </Show>}</For>
    </Show>
  }>
    <button type="button" class="button" disabled={action.pending() || !scope()} onClick={() => void action.run(() => untrack(() => window.api.unmount(scope()!, mount()!.id)), 'Drive unmounted.')}>Unmount</button>
  </Show>;
  const mountMenu = () => <Show when={(mount() && daemon()?.mode === 'managed') || (props.detailed && props.profile)}>
    <OptionsMenu label="Mount options">{(close) => <>
      <Show when={props.detailed && needsBinding()}>
        <strong>{props.profile?.name}</strong><small>{path()} · {props.profile?.vfsCacheMode} cache{props.profile?.readOnly ? ' · Read-only' : ''}</small>
        <Show when={daemon()?.mode === 'attached'}><small>Path on {daemonHostLabel(daemon())}</small></Show>
      </Show>
      <Show when={mount() && daemon()?.mode === 'managed'}>
        <button type="button" class="button quiet" disabled={action.pending()} onClick={() => { close(); void action.run(() => untrack(() => window.api.revealMount(mount()!.id))); }}>Open folder</button>
      </Show>
      <Show when={props.detailed && props.profile}>{(profile) => (
        <>
          <Show when={mount()}><button type="button" class="button quiet" disabled={action.pending() || !scope()} onClick={() => { close(); void action.run(
            () => untrack(() => window.api.vfsRefresh(scope()!, profile().remote, profile().remotePath)), 'VFS cache refreshed.'); }}>Refresh VFS cache</button></Show>
          <button type="button" class="button quiet" disabled={action.pending()} onClick={() => { close(); props.edit?.(profile()); }}>Edit</button>
          <div class="action-danger"><Confirm label="Delete profile" question={mount() ? 'Delete the profile? The drive will stay mounted.' : 'Delete this mount profile?'}
            disabled={action.pending()} action={() => window.api.deleteMountProfile(profile().id)} /></div>
        </>
      )}</Show>
    </>}</OptionsMenu></Show>;
  return (
    <article ref={row} tabIndex={-1} class="ledger-row" data-mount={props.profile?.id}>
      <Show when={props.detailed && needsBinding() && !mount()} fallback={<>
          <div class="ledger-heading">
            <div class="row"><DriveArt encrypted={remote()?.isCrypt} mounted={mount()?.status === 'mounted'} /><strong>{props.profile?.name ?? 'External mount'}</strong>
              <span class="chip" classList={{ positive: mount()?.status === 'mounted' }}>{mount()?.status ?? 'Saved'}</span>
              <Show when={activeTransfers().length}>
                <button type="button" class="transfer-pill" onClick={() => props.navigate('Transfers')}>
                  <Activity size={13} aria-hidden="true" /> {activeTransfers().length} active <span>{formatSpeed(transferSpeed())}</span>
                </button>
              </Show>
            </div>
            <Show when={props.profile}>{(profile) => (
              <div class="actions">
                <dl class="mount-facts"><div><dt>VFS cache</dt><dd>{profile().vfsCacheMode}</dd></div>
                  <Show when={props.detailed && profile().vfsCacheMaxSize}><div><dt>Max size</dt><dd>{profile().vfsCacheMaxSize}</dd></div></Show>
                  <Show when={props.detailed && profile().vfsCacheMaxAge}><div><dt>Max age</dt><dd>{profile().vfsCacheMaxAge}</dd></div></Show>
                </dl>
                <Show when={props.detailed}>
                  <Show when={profile().autoMount}><span class="chip">Auto-mount</span></Show>
                  <Show when={profile().readOnly}><span class="chip">Read-only</span></Show>
                </Show>
              </div>
            )}</Show>
          </div>
          <VolumeConduit remoteLayout mountPoint={path()} spec={spec()} remote={remote()} remotes={remotes()}
            browseAction={<Show when={!needsBinding() && remote()}>{(source) => <button class="button primary route-button" title={`Browse ${spec()}`}
              onClick={() => { props.store.setBrowserTarget({ remote: source().name, path: parseSpec(spec())?.path ?? '' }); props.navigate('Browser'); }}>
              <FolderOpen size={14} />Browse</button>}</Show>}
            mountAction={mountAction()} mountMenu={mountMenu()} />
          <Show when={daemon()?.mode === 'attached'}><small class="secondary">Path on {daemonHostLabel(daemon())}</small></Show>
          <Show when={needsBinding()}><small class="secondary">{props.profile?.configId === null
            ? 'Not bound to a configuration' : 'Saved for another rclone configuration'}</small></Show>
          <Show when={remoteMissing()}><small class="secondary">{props.profile?.remote} is not in this rclone configuration.</small></Show>
      </>}>
        <div class="row unbound-profile">
          <DriveArt mounted={false} /><strong>{props.profile?.name}</strong>
          <span class="path secondary" title={path()}>{spec()}</span>
          <small class="secondary">{props.profile?.configId === null ? 'Not bound to a configuration' : 'Saved for another rclone configuration'}</small>
          {mountAction()}{mountMenu()}
        </div>
      </Show>
      <Feedback action={action} />
    </article>
  );
}

export function MountLedger(props: PageProps & { add: () => void }) {
  const external = () => props.store.snapshot()?.mounts.filter(({ profileId }) => !profileId) ?? [];
  const connected = () => props.store.snapshot()?.daemon.state === 'running';
  const remotesStale = () => !!props.store.snapshot()?.stale.remotes;
  const hasRemotes = () => (props.store.snapshot()?.remotes.length ?? 0) > 0;
  const emptyRemotes = () => connected() && !remotesStale() && !hasRemotes();
  const [selection, select] = createSignal<string>();
  const drives = createMemo(() => {
    const rows = new Map<string, { profile?: MountProfile; external?: ActiveMount }>();
    for (const profile of props.store.settings().mounts) rows.set(`profile:${profile.id}`, { profile });
    for (const mount of external()) rows.set(`external:${mount.id}`, { external: mount });
    return rows;
  });
  const selected = () => drives().has(selection() ?? '') ? selection() : drives().keys().next().value;
  return (
    <div class="workspace drive-bay">
      <section class="work-column">
        <SectionHeader title="Active drive bay">
          <div class="actions">
            <button type="button" class="button" aria-label="Refresh" title="Refresh" disabled={props.store.refreshing()} onClick={() => void props.store.refresh()}><RefreshCw size={15} /></button>
            <button type="button" class="button primary" disabled={!hasRemotes()}
              title={hasRemotes() ? undefined : emptyRemotes() ? 'Connect a remote first.' : remotesStale() ? 'Remote list could not be verified.' : 'Connect to rclone first.'}
              onClick={() => props.add()}><Plus size={15} />New mount</button>
          </div>
        </SectionHeader>
        <Show when={drives().size} fallback={<Empty>
          {emptyRemotes() ? 'Connect a remote before creating a mount profile.' : connected() && remotesStale() && !hasRemotes() ? 'The remote list could not be loaded.' : 'No saved mount profiles.'}
        </Empty>}>
          <div class="drive-map">
            <div class="drive-host"><HostArt /><strong>{daemonHostLabel(props.store.snapshot()?.daemon)}</strong>
              <small>{props.store.snapshot()?.mounts.filter((mount) => mount.status === 'mounted').length} mounted</small>
            </div>
            <div>
              <For each={[...drives().keys()]}>{(id) => (
                <DriveRoute {...props} profile={drives().get(id)?.profile} external={drives().get(id)?.external}
                  selected={selected() === id} select={() => select(id)} />
              )}</For>
            </div>
          </div>
        </Show>
      </section>
      <Show when={selected()} keyed>{(id) => (
        <aside class="inspector">
          <h2>Mount details</h2>
          <MountRow {...props} profile={drives().get(id)?.profile} external={drives().get(id)?.external} />
        </aside>
      )}</Show>
    </div>
  );
}
