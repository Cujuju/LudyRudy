import '../styles/remotes.css';
import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { Activity, Copy, FolderOpen, LockKeyhole, Pencil, Plus, Trash2 } from 'lucide-solid';
import { dependentsMessage, remoteDependents } from '@shared/remoteDependents';
import type { MountProfile, RemoteSummary } from '@shared/types';
import { StorageSummary } from '../components/StorageSummary';
import { DriveArt } from '../components/DriveArt';
import { CryptDrawer } from '../components/CryptDrawer';
import { MountButton, MountRow, Prerequisites } from '../components/MountLedger';
import { MountDrawer } from '../components/MountDrawer';
import { ProviderIcon } from '../components/ProviderIcon';
import { RemoteDrawer } from '../components/RemoteDrawer';
import { Confirm, Empty, Feedback, OptionsMenu, PageHeader } from '../components/ui';
import { VolumeConduit } from '../components/VolumeConduit';
import { daemonHostLabel } from '../lib/platform';
import { providerName } from '../lib/remotes';
import { useAction } from '../lib/actions';
import type { PageProps } from '../store';

type DrawerState = { kind: 'add' } | { kind: 'edit'; remote: RemoteSummary } | { kind: 'crypt'; template?: RemoteSummary; target?: string } | { kind: 'mount'; remote: string; profile?: MountProfile };

type RemoteTree = ReturnType<typeof groupRemotes>;

function groupRemotes(remotes: RemoteSummary[]) {
  const byName = new Map(remotes.map((remote) => [remote.name, remote]));
  const parents = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const remote of remotes) {
    const target = remote.targetRemote;
    if (!remote.isCrypt || !target || !byName.has(target)) continue;
    let ancestor: string | undefined = target;
    while (ancestor && ancestor !== remote.name) ancestor = parents.get(ancestor);
    if (ancestor) continue;
    parents.set(remote.name, target);
    const siblings = children.get(target) ?? [];
    siblings.push(remote.name);
    children.set(target, siblings);
  }
  return { byName, children, roots: remotes.map(({ name }) => name).filter((name) => !parents.has(name)) };
}

function remoteRoutes(store: PageProps['store'], name: string) {
  const snapshot = store.snapshot();
  const mounts = snapshot?.mounts ?? [];
  const profiles = store.settings().mounts.filter((profile) => profile.remote === name &&
    profile.configId && profile.configId === snapshot?.daemon.configId);
  const routes = new Map<string, { name: string; path: string; remotePath: string; profile?: MountProfile; activeId?: string }>();
  for (const profile of profiles) {
    const active = mounts.find((mount) => mount.profileId === profile.id);
    routes.set('profile:' + profile.id, { name: profile.name, path: active?.mountPoint ?? profile.mountPoint,
      remotePath: profile.remotePath, profile, activeId: active?.id });
  }
  for (const mount of mounts) {
    if (mount.fs.startsWith(name + ':') && !routes.has('profile:' + mount.profileId)) {
      routes.set('active:' + mount.id, { name: mount.mountPoint, path: mount.mountPoint,
        remotePath: mount.fs.slice(name.length + 1), activeId: mount.id });
    }
  }
  return routes;
}

function RemoteRow(props: PageProps & { name: string; selected?: string; select: (name: string) => void; tree: RemoteTree; visible: ReadonlySet<string>; mountedOnly: boolean; open: (drawer: DrawerState) => void }) {
  const action = useAction();
  const remote = () => props.tree.byName.get(props.name)!;
  const children = () => props.tree.children.get(props.name) ?? [];
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const routes = createMemo(() => remoteRoutes(props.store, props.name));
  const deleteBlocker = createMemo(() => {
    if (remote().source !== 'file') return null;
    const snapshot = props.store.snapshot();
    const settings = props.store.settings();
    return dependentsMessage(props.name, remoteDependents(props.name, { remotes: remotes(), mounts: snapshot?.mounts ?? [],
      profiles: settings.mounts, jobs: settings.jobs, configId: snapshot?.daemon.configId ?? null }));
  });
  // The blocker explains a refused delete, so it shows only after the user asks to delete.
  const [blockerShown, setBlockerShown] = createSignal(false);
  const scope = () => props.store.daemonScope();
  const browse = (path: string) => <button class="button route-button" title={`Browse ${props.name}:${path}`}
    onClick={() => { props.store.setBrowserTarget({ remote: props.name, path }); props.navigate('Browser'); }}><FolderOpen size={14} />Browse</button>;
  const testConnection = () => (<button class="icon-button" aria-label="Test connection" title="Test connection" disabled={action.pending()}
    onClick={() => void action.run(() => untrack(() => window.api.testRemote(props.name)), 'Connection passed.')}><Activity size={16} /></button>);
  const configurationActions = () => <>
    <button class="icon-button" aria-label={remote().isCrypt ? "Edit vault" : "Edit"} title={remote().isCrypt ? "Edit vault" : "Edit"} onClick={() => props.open({ kind: 'edit', remote: remote() })}><Pencil size={16} /></button>
    <Show when={remote().isCrypt}><button class="icon-button" aria-label="Use as template" title="Use as template" onClick={() => props.open({ kind: 'crypt', template: remote() })}><Copy size={15} /></button></Show>
    <Show when={deleteBlocker()} fallback={
      <Confirm label={remote().isCrypt ? "Delete vault" : "Delete"} icon={<Trash2 size={16} />} question={`Delete ${props.name} from rclone configuration?`} disabled={action.pending()}
        action={() => window.api.deleteRemote(props.name)} />}>{(blocker) =>
      <button type="button" class="icon-button danger-text" aria-label={remote().isCrypt ? "Delete vault" : "Delete"} title={blocker()}
        aria-disabled="true" aria-expanded={blockerShown()} onClick={() => setBlockerShown((shown) => !shown)}><Trash2 size={16} /></button>}
    </Show>
  </>;
  return (
    <article class="remote-well" classList={{ 'vault-well': remote().isCrypt, selected: props.name === props.selected }} aria-label={props.name} data-remote={props.name}>

        <div class="remote-heading">
          <div class="row">
            <button type="button" class="remote-select row" aria-label={props.name} aria-pressed={props.name === props.selected}
              onClick={() => props.select(props.name)}><ProviderIcon type={remote().type} />
            <span class="remote-name">
              <Show when={!remote().isCrypt}><small class="secondary">{providerName(remote().type)}</small></Show>
              <strong>{props.name}</strong>
            </span></button>
            {testConnection()}
            <Show when={remote().isCrypt}><span class="chip encrypted">Encrypted</span></Show>
            <Show when={remote().source === 'environment'}><span class="chip" title="Defined by environment variables where rclone runs. Change it there.">Environment</span></Show>
          </div>
          <div class="actions remote-actions">
            <Show when={!routes().size}>{browse('')}</Show>
            <Show when={!remote().isCrypt}><button class="button" onClick={() => props.open({ kind: 'crypt', target: props.name })}><LockKeyhole size={15} /> Create vault</button></Show>
            <button class="button" onClick={() => props.open({ kind: 'mount', remote: props.name })}><Plus size={15} /> Add mount</button>
            <Show when={remote().source === 'file'}>{configurationActions()}</Show>
          </div>
        </div>
      <For each={[...routes().keys()].filter((id) => !props.mountedOnly || routes().get(id)?.activeId)}>
        {(id) => <Show when={routes().get(id)}>{(route) => <section class="vault-route" tabindex="-1" data-profile={route().profile?.id} data-mount={route().profile?.id}>
          <VolumeConduit remoteLayout mountPoint={route().path} spec={props.name + ':' + route().remotePath} remote={remote()} remotes={remotes()}
            browseAction={browse(route().remotePath)}
            mountAction={<Show when={route().activeId} fallback={<Show when={route().profile}>{(profile) =>
              <MountButton store={props.store} profile={profile()} remoteAvailable action={action} label="Mount" />}</Show>}>{(activeId) =>
              <button class="button route-button" disabled={!scope() || action.pending()} onClick={() => void action.run(
                () => untrack(() => window.api.unmount(scope()!, activeId())), 'Drive unmounted.')}>Unmount</button>}</Show>}
            mountMenu={<OptionsMenu label="Mount options">{(close) => <><strong>{route().name}</strong>
                <Show when={props.store.snapshot()?.daemon.mode === 'attached'}><small>Path on {daemonHostLabel(props.store.snapshot()?.daemon)}</small></Show>
                <Show when={route().activeId && props.store.snapshot()?.daemon.mode === 'managed'}>
                  <button class="button quiet" onClick={() => { close(); void action.run(() => untrack(() => window.api.revealMount(route().activeId!))); }}>Open folder</button>
                </Show>
                <Show when={route().profile}>{(profile) => <>
                  <Show when={route().activeId}><button class="button quiet" disabled={!scope() || action.pending()} onClick={() => { close(); void action.run(
                    () => untrack(() => window.api.vfsRefresh(scope()!, props.name, route().remotePath)), 'VFS cache refreshed.'); }}>Refresh VFS cache</button></Show>
                  <button class="button quiet" aria-label="Edit mount profile" onClick={() => { close(); props.open({ kind: 'mount', remote: props.name, profile: profile() }); }}><Pencil size={15} /> Edit mount profile</button>
                  <Confirm label="Delete profile" question={route().activeId ? 'Delete the profile? The drive will stay mounted.' : 'Delete this mount profile?'}
                    action={() => window.api.deleteMountProfile(profile().id)} />
                </>}</Show>
              </>}</OptionsMenu>} />
        </section>}</Show>}
      </For>
      <Feedback action={action} />
      <Show when={blockerShown() && deleteBlocker()}>{(blocker) => <p class="banner" role="status">{blocker()}</p>}</Show>
      <For each={children().filter((name) => props.visible.has(name))}>{(name) => <RemoteRow {...props} name={name} />}</For>
    </article>
  );
}

export function Storage(props: PageProps) {
  const [drawer, setDrawer] = createSignal<DrawerState>();
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const tree = createMemo(() => groupRemotes(remotes()));
  const [mountedOnly, setMountedOnly] = createSignal(false);
  const mounts = () => props.store.snapshot()?.mounts ?? [];
  const visible = createMemo(() => {
    const names = new Set<string>();
    function visit(name: string): boolean {
      const children = tree().children.get(name) ?? [];
      const descendant = children.map(visit).some(Boolean);
      if (!mountedOnly() || descendant || mounts().some((m) => m.fs.startsWith(name + ':'))) names.add(name);
      return names.has(name);
    }
    tree().roots.forEach(visit);
    return names;
  });
  const otherProfiles = () => props.store.settings().mounts.filter((p) =>
    (!p.configId || p.configId !== props.store.snapshot()?.daemon.configId || !tree().byName.has(p.remote))
    && (!mountedOnly() || mounts().some((m) => m.profileId === p.id)));
  const otherMounts = () => mounts().filter((m) => !tree().byName.has(m.fs.split(':')[0]!) && !otherProfiles().some((p) => p.id === m.profileId));
  const connected = () => props.store.snapshot()?.daemon.state === 'running';
  const close = () => setDrawer(undefined);
  const [selected, select] = createSignal<string>();
  const detail = createMemo(() => {
    const name = selected();
    return name && visible().has(name) ? name : tree().roots.find((root) => visible().has(root));
  });
  const routes = createMemo(() => remoteRoutes(props.store, detail() ?? ''));

  return (
    <>
      <div class="workspace">
        <div class="work-column">
          <PageHeader title="Storage">
            <div class="actions">
              <Show when={!!mounts().length && props.store.daemonScope()} keyed>{(scope) =>
                <Confirm label="Unmount all" question="Unmount every active drive?" action={() => window.api.unmountAll(scope)} />}</Show>
              <select class="button" aria-label="Filter storage" onChange={(e) => setMountedOnly(e.currentTarget.value === 'mounted')}>
                <option value="all">All storage</option><option value="mounted">Mounted</option>
              </select>
              <button class="button primary" type="button" disabled={!connected()} onClick={() => setDrawer({ kind: 'add' })}><Plus size={16} /> Add remote</button>
            </div>
          </PageHeader>
          <div class="ledger-heading secondary"><strong>Remotes · {visible().size}</strong><span>{mounts().filter((m) => m.status === 'mounted').length} mounted</span></div>
          <For each={tree().roots.filter((name) => visible().has(name))} fallback={<Show when={!otherProfiles().length && !otherMounts().length}><Empty>{mountedOnly() ? 'No mounted drives.' : connected() ? 'No cloud remotes.' : 'Connect to rclone to see configured remotes.'}</Empty></Show>}>
            {(name) => <RemoteRow {...props} name={name} selected={detail()} select={select} tree={tree()} visible={visible()} mountedOnly={mountedOnly()} open={setDrawer} />}
          </For>
          <Show when={otherProfiles().length || otherMounts().length}><section class="remote-well other-mounts" aria-labelledby="other-mounts-heading">
            <header class="remote-name"><h2 id="other-mounts-heading">Other mounts</h2>
              <small class="secondary">Not linked to a remote in this rclone configuration.</small></header>
            <For each={otherProfiles().map((p) => p.id)}>{(id) =>
              <MountRow {...props} detailed profile={otherProfiles().find((p) => p.id === id)} edit={(profile) => setDrawer({ kind: 'mount', remote: profile.remote, profile })} />}</For>
            <For each={otherMounts()}>{(mount) => <MountRow {...props} external={mount} />}</For>
          </section></Show>
          <Prerequisites {...props} mountingOnly />
        </div>
        <Show when={detail()} keyed>{(name) => (
          <aside class="inspector storage-details">
            <h2>Storage details</h2>
            <StorageSummary remote={tree().byName.get(name)!} remotes={remotes()} />
            <button class="button primary" onClick={() => { props.store.setBrowserTarget({ remote: name, path: '' }); props.navigate('Browser'); }}>
              <FolderOpen size={15} /> Browse {name}
            </button>
            <For each={tree().children.get(name)?.filter((child) => visible().has(child))}>{(child) => (
              <button class="button" onClick={() => select(child)}><LockKeyhole size={15} />{child}</button>
            )}</For>
            <For each={[...routes().keys()].filter((id) => !mountedOnly() || routes().get(id)?.activeId)}>{(id) => (
              <Show when={routes().get(id)}>{(route) => (
                <section class="work-column">
                  <div class="row"><DriveArt mounted={!!route().activeId} encrypted={tree().byName.get(name)?.isCrypt} />
                    <div><strong>{route().name}</strong><p class="secondary path selectable">{route().path}</p></div>
                  </div>
                  <dl class="properties">
                    <div><dt>Remote path</dt><dd class="path">{name}:{route().remotePath}</dd></div>
                    <Show when={route().profile}>{(profile) => <>
                      <div><dt>VFS cache</dt><dd>{profile().vfsCacheMode}</dd></div>
                      <div><dt>Auto-mount</dt><dd>{profile().autoMount ? 'On' : 'Off'}</dd></div>
                    </>}</Show>
                  </dl>
                </section>
              )}</Show>
            )}</For>
          </aside>
        )}</Show>
      </div>
      <Show when={drawer()} keyed>{(current) => {
        switch (current.kind) {
          case 'add': return <RemoteDrawer store={props.store} close={close} />;
          case 'edit': return <RemoteDrawer store={props.store} remote={current.remote} close={close} />;
          case 'crypt': return <CryptDrawer store={props.store} remotes={remotes()} template={current.template} target={current.target} close={close} saved={(remote, mount) => {
            if (mount) setDrawer({ kind: 'mount', remote });
            else close();
          }} />;
          case 'mount': return <MountDrawer store={props.store} profile={current.profile} remote={current.remote} remotes={remotes()} cache={props.store.settings().daemon.defaultVfsCacheMode}
            daemon={props.store.snapshot()?.daemon} backendAvailable={props.store.snapshot()?.prereqs.mountBackend.available ?? false} close={close} />;
        }
      }}</Show>
    </>
  );
}
