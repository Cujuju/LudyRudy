import '../styles/remotes.css';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { ArrowLeftRight, ChevronRight, CornerDownRight, HardDrive, LockKeyhole, Plus } from 'lucide-solid';
import type { ActiveMount, MountProfile, RemoteSummary } from '@shared/types';
import { DriveArt } from '../components/DriveArt';
import { CryptDrawer } from '../components/CryptDrawer';
import { matchesMount, MountRow, Prerequisites } from '../components/MountLedger';
import { MountDrawer } from '../components/MountDrawer';
import { ProviderIcon } from '../components/ProviderIcon';
import { RemoteDrawer } from '../components/RemoteDrawer';
import { Confirm, Empty, PageHeader } from '../components/ui';
import { formatSpeed } from '../lib/format';
import { providerName, storageProvider } from '../lib/remotes';
import type { PageProps } from '../store';
import { StorageDetails } from './StorageDetails';

export type DrawerState = { kind: 'add' } | { kind: 'edit'; remote: RemoteSummary } | { kind: 'crypt'; template?: RemoteSummary; target?: string } | { kind: 'mount'; remote: string; profile?: MountProfile };

export interface StorageRoute { name: string; path: string; remotePath: string; profile?: MountProfile; active?: ActiveMount }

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
  const routes = new Map<string, StorageRoute>();
  for (const profile of profiles) {
    const active = mounts.find((mount) => mount.profileId === profile.id);
    routes.set('profile:' + profile.id, { name: profile.name, path: active?.mountPoint ?? profile.mountPoint,
      remotePath: profile.remotePath, profile, active });
  }
  for (const mount of mounts) {
    if (mount.fs.startsWith(name + ':') && !routes.has('profile:' + mount.profileId)) {
      routes.set('active:' + mount.id, { name: mount.mountPoint, path: mount.mountPoint,
        remotePath: mount.fs.slice(name.length + 1), active: mount });
    }
  }
  return routes;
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

  const [selected, select] = createSignal<{ name: string; id?: string }>();
  const groups = createMemo(() => {
    const result = new Map<string, string[]>();
    function members(name: string): string[] {
      return visible().has(name) ? [name, ...(tree().children.get(name) ?? []).flatMap(members)] : [];
    }
    for (const root of tree().roots) if (visible().has(root)) result.set(root, members(root));
    return result;
  });
  const routes = createMemo(() => {
    const result = new Map<string, Map<string, StorageRoute>>();
    for (const name of visible()) {
      const rows = remoteRoutes(props.store, name);
      if (mountedOnly()) for (const [id, row] of rows) if (!row.active) rows.delete(id);
      result.set(name, rows);
    }
    return result;
  });
  const detail = createMemo(() => {
    const target = selected();
    const first = groups().values().next().value;
    const name = target && visible().has(target.name) ? target.name : first?.find((n) => routes().get(n)?.size) ?? first?.[0];
    if (!name) return;
    const rows = routes().get(name)!;
    const id = target?.name === name && target.id && rows.has(target.id) ? target.id : rows.keys().next().value;
    const root = [...groups()].find(([, names]) => names.includes(name))![0];
    return { name, root, id, route: id ? rows.get(id) : undefined };
  });
  const vaults = createMemo(() => remotes().filter((remote) => remote.isCrypt && visible().has(remote.name)).length);
  const providerCount = () => visible().size - vaults();
  function routeStatus(route: StorageRoute) {
    if (!route.active) return route.profile?.readOnly ? 'Saved · Read-only' : 'Saved';
    if (route.active.status !== 'mounted') return route.active.status;
    const spec = route.active.fs;
    const transfers = props.store.snapshot()?.stats?.transferring?.filter((item) =>
      matchesMount(item.srcFs, spec) || matchesMount(item.dstFs, spec));
    if (transfers?.length) return formatSpeed(transfers.reduce((sum, item) => sum + item.speed, 0));
    return route.profile?.autoMount ? 'Auto-mount on' : 'Mounted';
  }
  let inspector: HTMLElement | undefined;
  function choose(name: string, id?: string) {
    select({ name, id });
    inspector?.focus({ preventScroll: true });
    inspector?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <>
      <div class="workspace storage-workspace">
        <div class="work-column">
          <PageHeader title="Storage">
            <div class="actions">
              <div class="segmented" role="group" aria-label="Filter storage">
                <button aria-pressed={!mountedOnly()} onClick={() => setMountedOnly(false)}>All storage</button>
                <button aria-pressed={mountedOnly()} onClick={() => setMountedOnly(true)}>Mounted</button>
              </div>
              <button class="button primary" type="button" disabled={!connected()} onClick={() => setDrawer({ kind: 'add' })}><Plus size={16} /> Add remote</button>
            </div>
          </PageHeader>
          <div class="ledger-heading secondary">
            <div class="row"><h2>Remotes</h2>{providerCount()} {providerCount() === 1 ? 'provider' : 'providers'} · {vaults()} {vaults() === 1 ? 'vault' : 'vaults'}</div>
            <span class="row"><HardDrive size={15} />{mounts().filter((m) => m.status === 'mounted').length} mounted</span>
          </div>
          <For each={[...groups().keys()]} fallback={<Show when={!otherProfiles().length && !otherMounts().length}><Empty>{mountedOnly() ? 'No mounted drives.' : connected() ? 'No cloud remotes.' : 'Connect to rclone to see configured remotes.'}</Empty></Show>}>
            {(root) => {
              const names = () => groups().get(root) ?? [];
              const withRoutes = createMemo(() => names().filter((name) => routes().get(name)?.size));
              const active = () => mounts().some((m) => m.status === 'mounted' && names().includes(m.fs.split(':')[0]!));
              return (
                <article class="remote-well" data-remote={root} classList={{ selected: root === detail()?.root }}>
                  <div class="remote-heading row">
                    <For each={names()}>{(name) => {
                      const remote = () => tree().byName.get(name)!;
                      return <button class="remote-select row" aria-label={name} aria-pressed={name === detail()?.name} onClick={() => choose(name)}>
                        <Show when={name === root} fallback={<><CornerDownRight size={14} /><LockKeyhole size={13} /></>}>
                          <span class="storage-logo"><ProviderIcon type={remote().type} size="lg" /></span>
                        </Show>
                        <strong>{name}</strong>
                        <Show when={name === root}><span class="secondary">· {providerName(remote().type)}</span></Show>
                        <Show when={remote().source === 'environment'}><span class="chip">Environment</span></Show>
                      </button>;
                    }}</For>
                    <span class="row secondary"><Show when={active()} fallback={withRoutes().length ? 'Saved' : 'No mounts'}>
                      <i class="status-dot" data-state="running" />Mounted</Show><ChevronRight size={15} /></span>
                  </div>
                  <For each={names()}>{(name) => <For each={[...routes().get(name)!.keys()]}>{(id) => {
                    const remote = () => tree().byName.get(name)!;
                    return <Show when={routes().get(name)?.get(id)}>{(route) =>
                      <button class="vault-route" data-mount={route().profile?.id} aria-label={route().name}
                        aria-pressed={name === detail()?.name && id === detail()?.id} onClick={() => choose(name, id)}>
                        <span class="row"><DriveArt mounted={route().active?.status === 'mounted'} encrypted={remote().isCrypt} />
                          <span><b>{route().name}</b><small class="path">{route().path}</small></span>
                        </span>
                        <span class="route-access row">
                          <Show when={remote().isCrypt} fallback={<span class="row"><ArrowLeftRight size={14} />Direct</span>}>
                            <span class="row encrypted"><LockKeyhole size={14} />Encrypted</span>
                          </Show>
                        </span>
                        <span class="row"><ProviderIcon type={storageProvider(remote(), remotes())} size="lg" />
                          <span><b>{remote().isCrypt ? remote().config.remote || 'Unavailable' : name + ':' + route().remotePath}</b>
                            <small>{withRoutes().length > 1 ? name + ' · ' : ''}{routeStatus(route())}</small>
                          </span>
                        </span>
                      </button>
                    }</Show>;
                  }}</For>}</For>
                </article>
              );
            }}
          </For>
          <Show when={otherProfiles().length || otherMounts().length}><section class="other-mounts" aria-labelledby="other-mounts-heading">
            <h2 id="other-mounts-heading">Other mounts</h2>
            <For each={otherProfiles().map((p) => p.id)}>{(id) =>
              <MountRow {...props} detailed profile={otherProfiles().find((p) => p.id === id)} edit={(profile) => setDrawer({ kind: 'mount', remote: profile.remote, profile })} />}</For>
            <For each={otherMounts()}>{(mount) => <MountRow {...props} external={mount} />}</For>
          </section></Show>

          <footer class="storage-footer row">
            <Prerequisites {...props} mountingOnly />
            <Show when={!!mounts().length && props.store.daemonScope()} keyed>{(scope) =>
              <Confirm label="Unmount all" question="Unmount every active drive?" action={() => window.api.unmountAll(scope)} />}</Show>
          </footer>
        </div>
        <Show when={detail()?.name} keyed>{(name) =>
          <StorageDetails {...props} ref={(element) => { inspector = element; }} open={setDrawer}
            remote={tree().byName.get(name)!} provider={tree().byName.get(detail()!.root)!} route={detail()?.route} />
        }</Show>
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
