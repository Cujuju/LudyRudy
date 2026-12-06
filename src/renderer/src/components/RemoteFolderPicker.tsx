import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { Portal } from 'solid-js/web';
import { createEscapeOwner } from '@cujuju/solidjs-hooks';
import { AlertTriangle, ChevronRight, Folder, FolderPlus, RefreshCw, X } from 'lucide-solid';
import type { DirectoryRef, RemoteEntry } from '@shared/types';
import { parentRemotePath } from '@shared/remotePath';
import { useAction } from '../lib/actions';
import { browseDirectory } from '../lib/browse';
import { createBrowserRequest, directoryKey } from '../lib/browserCache';
import { initialPickerPath, newFolderTarget, pickerFolders } from '../lib/remotePathField';
import type { AppStore } from '../store';
import { ProviderIcon } from './ProviderIcon';
import { Empty, Feedback, SearchField } from './ui';

export interface RemoteFolderPickerProps {
  store: AppStore;
  remote: string;
  remoteType?: string;
  initialPath: string;
  mode: 'crypt' | 'mount';
  select: (path: string) => void;
  close: () => void;
  focusFallback: () => HTMLElement | undefined;
}

export function RemoteFolderPicker(props: RemoteFolderPickerProps) {
  const remote = untrack(() => props.remote);
  const startPath = untrack(() => initialPickerPath(props.initialPath));
  const [directory, setDirectory] = createSignal<DirectoryRef>({ remote, path: startPath });
  const [filter, setFilter] = createSignal('');
  const [creating, setCreating] = createSignal(false);
  const [folderName, setFolderName] = createSignal('');
  const [duplicateNotice, setDuplicateNotice] = createSignal('');
  const mkdirAction = useAction();
  let dialog!: HTMLDialogElement;
  let newFolderInput: HTMLInputElement | undefined;
  let newFolderButton: HTMLButtonElement | undefined;
  let pressedBackdrop = false;
  const previousFocus = document.activeElement;

  const cache = untrack(() => props.store.browserCache);
  const session = untrack(() => props.store.browserSession());
  const scope = untrack(() => props.store.daemonScope());
  const sameSession = () => untrack(() => props.store.browserSession()) === session;
  const connected = createMemo(() => props.store.snapshot()?.daemon.state === 'running');

  createEffect(() => {
    if (props.store.browserSession() !== session) props.close();
  });

  const listing = createBrowserRequest({
    key: (target: DirectoryRef & { key: string }) => target.key,
    peek: ({ remote: name, path }) => {
      const cached = cache.peekDirectory({ remote: name, path });
      return cached && { value: cached.items, fresh: cached.fresh };
    },
    fetch: ({ remote: name, path }, force, signal) => {
      const dir = { remote: name, path };
      return cache.loadDirectory(dir, (abort) => browseDirectory(dir, abort), { force, signal });
    },
  }, sameSession);

  const featuresRequest = createBrowserRequest({
    key: (name: string) => name,
    peek: cache.peekRemoteFeatures,
    fetch: (name, force, signal) => cache.loadRemoteFeatures(name, () => {
      if (!scope || !sameSession()) return Promise.reject(new Error('Connect to rclone to inspect this remote.'));
      return window.api.remoteFeatures(scope, name);
    }, { force, signal }),
  }, sameSession);

  const key = createMemo(() => directoryKey(directory().remote, directory().path));
  const request = createMemo(() => connected() ? { ...directory(), key: key() } : false);
  const featureTarget = createMemo(() => connected() && scope ? remote : false);

  createEffect(() => { void listing.load(request()); });
  createEffect(() => { void featuresRequest.load(featureTarget()); });

  const current = () => listing.current(request());
  const entries = () => current()?.value;
  const loading = () => current()?.loading ?? false;
  const loadError = () => current()?.error ?? '';
  const folders = createMemo(() => pickerFolders(entries() ?? [], filter()));
  const duplicateFolderNames = createMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries() ?? []) {
      if (entry.isDir) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name));
  });
  const parts = createMemo(() => directory().path.split('/').filter(Boolean));
  const currentFeatures = () => featuresRequest.current(featureTarget());
  const resolvedFeatures = () => currentFeatures()?.value;
  const featuresError = () => currentFeatures()?.error ?? '';
  const featuresReady = () => !!resolvedFeatures() && !currentFeatures()?.loading && !featuresError();
  const requiresBucket = () => featuresReady() && (resolvedFeatures()?.requiresBucket ?? false);
  const atRoot = () => directory().path === '';
  const rootBlocked = () => atRoot() && (!featuresReady() || requiresBucket());
  const cryptListingPending = () => props.mode === 'crypt' && (loading() || entries() === undefined);
  const nonEmptyCrypt = () => props.mode === 'crypt' && !rootBlocked() && !loading() && !loadError() && (entries()?.length ?? 0) > 0;
  const itemCount = () => entries()?.length ?? 0;

  function dismiss() {
    if (mkdirAction.pending()) return;
    if (creating()) {
      setCreating(false);
      setFolderName('');
      mkdirAction.clear();
      newFolderButton?.focus();
      return;
    }
    props.close();
  }

  const outsideDialog = (event: MouseEvent) => {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
  };

  createEscapeOwner({ open: () => true, onDismiss: dismiss });
  onCleanup(() => {
    dialog?.close();
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    else props.focusFallback()?.focus();
  });

  function navigate(path: string) {
    if (mkdirAction.pending()) return;
    mkdirAction.clear();
    batch(() => {
      setFilter('');
      setCreating(false);
      setFolderName('');
      setDuplicateNotice('');
      setDirectory({ remote, path });
    });
  }

  function openFolder(entry: RemoteEntry) {
    if (duplicateFolderNames().has(entry.name)) {
      setDuplicateNotice(`More than one folder is named "${entry.name}". Rename one in your provider before selecting it by path.`);
      return;
    }
    navigate(entry.path);
  }

  function refresh() {
    if (mkdirAction.pending()) return;
    const target = untrack(request);
    if (target) void listing.load(target, true);
  }

  function retryFeatures() {
    const target = untrack(featureTarget);
    if (target) void featuresRequest.load(target, true);
  }

  function startNewFolder() {
    if (rootBlocked() || !scope || !sameSession() || mkdirAction.pending()) return;
    mkdirAction.clear();
    setDuplicateNotice('');
    setFolderName('');
    setCreating(true);
    queueMicrotask(() => newFolderInput?.focus());
  }

  async function createFolder(event: SubmitEvent) {
    event.preventDefault();
    if (!scope || !sameSession() || rootBlocked()) return;
    const base = untrack(directory);
    let target = '';
    const ok = await mkdirAction.run(async () => {
      if (!sameSession()) throw new Error('The rclone connection changed.');
      target = newFolderTarget(base.path, untrack(folderName));
      await window.api.mkdir(scope, base, target);
    });
    if (!ok || !sameSession()) return;
    cache.invalidateDirectory(remote, base.path);
    cache.invalidateDirectory(remote, target);
    navigate(target);
  }

  return (
    <Portal ref={() => { dialog.showModal(); dialog.querySelector<HTMLElement>('input[type="search"]')?.focus(); }}>
      <dialog ref={dialog} class="modal-dialog folder-picker-dialog" aria-label={`Choose folder on ${remote}`}
        onCancel={(event) => { event.preventDefault(); dismiss(); }}
        onPointerDown={(event) => { pressedBackdrop = outsideDialog(event); }}
        onClick={(event) => { if (pressedBackdrop && outsideDialog(event)) dismiss(); }}>
        <header class="section-header">
          <div class="row">
            <Show when={props.remoteType}>{(type) => <ProviderIcon type={type()} size="sm" />}</Show>
            <div>
              <h2>Choose folder</h2>
              <p class="secondary path">{remote}:</p>
            </div>
          </div>
          <button type="button" class="icon-button" aria-label="Close folder picker" disabled={mkdirAction.pending()} onClick={dismiss}>
            <X size={18} />
          </button>
        </header>

        <div class="folder-picker-bar">
          <nav class="folder-picker-crumbs" aria-label="Folder path">
            <button type="button" class="text-button path" aria-current={atRoot() ? 'location' : undefined}
              disabled={mkdirAction.pending()} onClick={() => navigate('')}>{remote}:</button>
            <For each={parts()}>{(part, index) => {
              const segmentPath = () => parts().slice(0, index() + 1).join('/');
              const isLast = () => index() === parts().length - 1;
              return (
                <>
                  <ChevronRight size={13} class="secondary" aria-hidden="true" />
                  <button type="button" class="text-button path" aria-current={isLast() ? 'location' : undefined}
                    disabled={mkdirAction.pending()} onClick={() => navigate(segmentPath())}>{part}</button>
                </>
              );
            }}</For>
          </nav>
          <button type="button" class="icon-button" aria-label="Refresh folders" title="Refresh folders"
            disabled={loading() || !connected() || mkdirAction.pending()} onClick={refresh}>
            <RefreshCw size={14} />
          </button>
        </div>

        <div class="folder-picker-controls">
          <SearchField label="Filter folders" value={filter()} onInput={setFilter} />
          <button ref={newFolderButton} type="button" class="button" disabled={rootBlocked() || !scope || mkdirAction.pending()}
            title={requiresBucket() && atRoot() ? 'Open a bucket or share before creating a folder' : 'Create a new folder here'}
            onClick={startNewFolder}>
            <FolderPlus size={14} aria-hidden="true" /> New folder
          </button>
        </div>

        <Show when={creating()}>
          <form class="folder-picker-mkdir" onSubmit={(event) => void createFolder(event)}>
            <input ref={newFolderInput} class="path" aria-label="New folder name" placeholder="New folder name"
              required disabled={mkdirAction.pending()} value={folderName()}
              onInput={(event) => setFolderName(event.currentTarget.value)} />
            <button type="submit" class="button primary" disabled={mkdirAction.pending() || !folderName().trim()}>Create</button>
            <button type="button" class="button" disabled={mkdirAction.pending()} onClick={dismiss}>Cancel</button>
          </form>
        </Show>

        <Show when={mkdirAction.message()}>
          <div class="folder-picker-notice"><Feedback action={mkdirAction} /></div>
        </Show>

        <Show when={duplicateNotice()}>{(message) => (
          <div class="folder-picker-notice">
            <p class="banner error" role="alert">{message()}</p>
          </div>
        )}</Show>

        <div class="folder-picker-list" role="region" aria-label="Folders" aria-busy={loading()}>
          <Show when={!loadError()} fallback={
            <div class="folder-picker-state">
              <p class="banner error" role="alert">{loadError()}</p>
              <div class="actions">
                <button type="button" class="button" disabled={mkdirAction.pending()} onClick={refresh}>Retry</button>
                <Show when={!atRoot()}>
                  <button type="button" class="button" disabled={mkdirAction.pending()} onClick={() => navigate(parentRemotePath(directory().path))}>Go up</button>
                  <button type="button" class="button" disabled={mkdirAction.pending()} onClick={() => navigate('')}>Go to root</button>
                </Show>
              </div>
            </div>
          }>
            <Show when={!loading() || entries() !== undefined} fallback={<Empty>Loading folders…</Empty>}>
              <For each={folders()} fallback={
                <Empty>{filter().trim()
                  ? 'No matching folders.'
                  : props.mode === 'crypt' && !rootBlocked() && itemCount() === 0
                    ? 'Empty folder. Ready for an encrypted vault.'
                    : requiresBucket() && atRoot()
                      ? 'No buckets or shares found on this remote.'
                      : 'No subfolders here.'}</Empty>
              }>{(entry) => (
                <button type="button" class="folder-picker-item" disabled={mkdirAction.pending()} onClick={() => openFolder(entry)}>
                  <Folder size={15} class="folder-picker-icon" aria-hidden="true" />
                  <span class="folder-picker-name path">{entry.name}</span>
                  <Show when={duplicateFolderNames().has(entry.name)}><span class="chip danger-text">Duplicate name</span></Show>
                  <Show when={requiresBucket() && atRoot()}><span class="chip">Share / bucket</span></Show>
                  <ChevronRight size={14} class="folder-picker-chevron" aria-hidden="true" />
                </button>
              )}</For>
            </Show>
          </Show>
        </div>

        <Show when={atRoot() && featuresError()}>
          <div class="folder-picker-notice">
            <div class="banner error" role="alert">
              <span>{featuresError()}</span>
              <button type="button" class="button" onClick={retryFeatures}>Retry</button>
            </div>
          </div>
        </Show>

        <Show when={requiresBucket() && atRoot()}>
          <div class="folder-picker-notice">
            <p class="banner" role="status">
              <span class="row"><AlertTriangle size={15} aria-hidden="true" />Choose a bucket or share below before selecting a folder.</span>
            </p>
          </div>
        </Show>

        <Show when={nonEmptyCrypt()}>
          <div class="folder-picker-notice">
            <p class="banner" role="status">
              <span class="row">
                <AlertTriangle size={15} aria-hidden="true" />
                This folder already contains {itemCount()} {itemCount() === 1 ? 'item' : 'items'}. Use an empty folder so encrypted files do not mix with existing data.
              </span>
            </p>
          </div>
        </Show>

        <footer class="folder-picker-footer">
          <span class="folder-picker-target secondary path" title={`${remote}:${directory().path}`}>
            {remote}:{directory().path || '(root)'}
          </span>
          <div class="actions">
            <button type="button" class="button" disabled={mkdirAction.pending()} onClick={() => props.close()}>Cancel</button>
            <button type="button" class="button primary" disabled={rootBlocked() || cryptListingPending() || mkdirAction.pending() || !!loadError()}
              onClick={() => props.select(directory().path)}>Select this folder</button>
          </div>
        </footer>
      </dialog>
    </Portal>
  );
}
