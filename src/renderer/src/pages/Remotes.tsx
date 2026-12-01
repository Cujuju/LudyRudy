import '../styles/remotes.css';
import { createMemo, createSignal, createUniqueId, For, Show, untrack } from 'solid-js';
import { Activity, ArrowLeftRight, ChevronDown, Copy, FolderOpen, HardDrive, LockKeyhole, Pencil, Plus, Trash2 } from 'lucide-solid';
import type { MountProfile, RemoteSummary } from '@shared/types';
import { CryptDrawer } from '../components/CryptDrawer';
import { MountDrawer } from '../components/MountDrawer';
import { ProviderIcon } from '../components/ProviderIcon';
import { RemoteDrawer } from '../components/RemoteDrawer';
import { Confirm, Empty, Feedback, PageHeader } from '../components/ui';
import { VolumeConduit } from '../components/VolumeConduit';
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

function RemoteRow(props: PageProps & { name: string; tree: RemoteTree; open: (drawer: DrawerState) => void }) {
  const action = useAction();
  const remote = () => props.tree.byName.get(props.name)!;
  const children = () => props.tree.children.get(props.name) ?? [];
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const routes = createMemo(() => {
    const snapshot = props.store.snapshot();
    const mounts = snapshot?.mounts ?? [];
    const profiles = props.store.settings().mounts.filter((profile) => profile.remote === props.name &&
      profile.configId && profile.configId === snapshot?.daemon.configId);
    const routes = new Map<string, { name: string; path: string; remotePath: string; profile?: MountProfile; mounted: boolean }>();
    for (const profile of profiles) {
      const active = mounts.find((mount) => mount.profileId === profile.id);
      routes.set('profile:' + profile.id, { name: profile.name, path: active?.mountPoint ?? profile.mountPoint,
        remotePath: profile.remotePath, profile, mounted: !!active });
    }
    for (const mount of mounts) {
      if (mount.fs.startsWith(props.name + ':') && !routes.has('profile:' + mount.profileId)) {
        routes.set('active:' + mount.id, { name: mount.mountPoint, path: mount.mountPoint,
          remotePath: mount.fs.slice(props.name.length + 1), mounted: true });
      }
    }
    return routes;
  });
  const vaultChoices = (): string[] => {
    const descendants = (name: string): string[] => (props.tree.children.get(name) ?? []).flatMap((child) => [child, ...descendants(child)]);
    return descendants(props.name);
  };
  const menuId = createUniqueId();
  let menu!: HTMLDivElement;
  const choose = (drawer: DrawerState) => { menu.hidePopover(); props.open(drawer); };
  const mountedVault = () => remote().isCrypt && routes().size > 0 && !props.tree.roots.includes(props.name);
  const testConnection = () => (<button class="icon-button" aria-label="Test connection" title="Test connection" disabled={action.pending()}
    onClick={() => void action.run(() => untrack(() => window.api.testRemote(props.name)), 'Connection passed.')}><Activity size={16} /></button>);
  const configurationActions = () => <>
    <button class="icon-button" aria-label={remote().isCrypt ? "Edit vault" : "Edit"} title={remote().isCrypt ? "Edit vault" : "Edit"} onClick={() => props.open({ kind: 'edit', remote: remote() })}><Pencil size={16} /></button>
    <Show when={remote().isCrypt}><button class="icon-button" aria-label="Use as template" title="Use as template" onClick={() => props.open({ kind: 'crypt', template: remote() })}><Copy size={15} /></button></Show>
    <Confirm label={remote().isCrypt ? "Delete vault" : "Delete"} icon={<Trash2 size={16} />} question={`Delete ${props.name} from rclone configuration?`} disabled={action.pending()}
      action={() => window.api.deleteRemote(props.name)} />
  </>;
  return (
    <article class="remote-well" classList={{ 'vault-well': remote().isCrypt }} aria-label={props.name} data-remote={props.name}>
      <Show when={!mountedVault()}>
        <div class="remote-heading">
          <div class="row"><ProviderIcon type={remote().type} /><div>
            <Show when={!remote().isCrypt}><small class="secondary">{providerName(remote().type)}</small></Show>
            <div class="row"><strong>{props.name}</strong>
              {testConnection()}
              <Show when={remote().isCrypt && !routes().size}><span class="chip encrypted">Encrypted</span></Show>
            </div>
          </div></div>
          <div class="actions remote-actions">
            <Show when={props.tree.roots.includes(props.name)}>
              <button class="button" popovertarget={menuId}><HardDrive size={15} /> Add mount <ChevronDown size={13} /></button>
              <div class="remote-mount-menu" id={menuId} popover="auto" ref={menu}>
                <button class="button" onClick={() => choose({ kind: 'mount', remote: props.name })}><Show when={remote().isCrypt} fallback={<><ArrowLeftRight size={15} /> Direct mount</>}><LockKeyhole size={15} /> Mount vault</Show></button>
                <For each={vaultChoices()}>{(name) => <button class="button" onClick={() => choose({ kind: 'mount', remote: name })}><LockKeyhole size={15} /> Mount {name}</button>}</For>
                <button class="button" onClick={() => choose({ kind: 'crypt', target: props.name })}><LockKeyhole size={15} /> New encrypted mount</button>
              </div>
            </Show>
            {configurationActions()}
          </div>
        </div>
      </Show>
      <Feedback action={action} />
      <For each={[...routes().keys()]} fallback={<Show when={remote().isCrypt}><VolumeConduit remoteLayout spec={props.name + ':'} remote={remote()} remotes={remotes()} /></Show>}>
        {(id) => <Show when={routes().get(id)}>{(route) => <section class={mountedVault() ? "vault-route" : "mount-route"} data-profile={route().profile?.id}>
          <div class="remote-heading">
            <div class="row"><HardDrive size={16} /><strong>{route().name}</strong><Show when={remote().isCrypt}><span class="chip encrypted">Encrypted</span></Show><Show when={mountedVault()}>{testConnection()}</Show></div>
            <div class="actions">
              <button class="button" onClick={() => { props.store.setBrowserTarget({ remote: props.name, path: route().remotePath }); props.navigate('Browser'); }}>
                <FolderOpen size={15} /> Browse</button>
              <Show when={route().profile}>{(profile) => <>
                <button class="icon-button" aria-label="Edit mount profile" title="Edit mount profile"
                  onClick={() => props.open({ kind: 'mount', remote: props.name, profile: profile() })}><Pencil size={16} /></button>
                <Confirm label="Delete profile" icon={<Trash2 size={16} />} question={route().mounted ? 'Delete the profile? The drive will stay mounted.' : 'Delete this mount profile?'}
                  action={() => window.api.deleteMountProfile(profile().id)} />
              </>}</Show>
            </div>
          </div>
          <VolumeConduit remoteLayout mountPoint={route().path} spec={props.name + ':' + route().remotePath} remote={remote()} remotes={remotes()} />
        </section>}</Show>}
      </For>
      <Show when={mountedVault()}>
        <details class="vault-settings"><summary>Vault settings</summary>
          <div class="actions"><strong>{props.name}</strong>{configurationActions()}</div>
        </details>
      </Show>
      <For each={children()}>{(name) => <RemoteRow {...props} name={name} />}</For>
    </article>
  );
}

export function Remotes(props: PageProps) {
  const [drawer, setDrawer] = createSignal<DrawerState>();
  const remotes = () => props.store.snapshot()?.remotes ?? [];
  const tree = createMemo(() => groupRemotes(remotes()));
  const connected = () => props.store.snapshot()?.daemon.state === 'running';
  const close = () => setDrawer(undefined);
  return (
    <>
      <PageHeader title="Remotes" description="Manage cloud connections and the vaults backed by them.">
        <div class="actions">
          <button class="button primary" type="button" disabled={!connected()} onClick={() => setDrawer({ kind: 'add' })}><Plus size={16} /> Add remote</button>
        </div>
      </PageHeader>
      <For each={tree().roots} fallback={<Empty>{connected() ? 'No cloud remotes.' : 'Connect to rclone to see configured remotes.'}</Empty>}>
        {(name) => <RemoteRow {...props} name={name} tree={tree()} open={setDrawer} />}
      </For>
      <Show when={drawer()} keyed>{(current) => {
        switch (current.kind) {
          case 'add': return <RemoteDrawer store={props.store} close={close} />;
          case 'edit': return <RemoteDrawer store={props.store} remote={current.remote} close={close} />;
          case 'crypt': return <CryptDrawer remotes={remotes()} template={current.template} close={close} saved={(remote, mount) => {
            if (mount) setDrawer({ kind: 'mount', remote });
            else close();
          }} />;
          case 'mount': return <MountDrawer profile={current.profile} remote={current.remote} remotes={remotes()} cache={props.store.settings().daemon.defaultVfsCacheMode}
            daemon={props.store.snapshot()?.daemon} backendAvailable={props.store.snapshot()?.prereqs.mountBackend.available ?? false} close={close} />;
        }
      }}</Show>
    </>
  );
}
