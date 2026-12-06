import { createEffect, createMemo, createSignal, createUniqueId, Show, untrack } from 'solid-js';
import { FolderOpen } from 'lucide-solid';
import type { DaemonScope } from '@shared/types';
import { createBrowserRequest } from '../lib/browserCache';
import { validateTypedRemotePath } from '../lib/remotePathField';
import type { AppStore } from '../store';
import { RemoteFolderPicker } from './RemoteFolderPicker';

export interface RemotePathFieldProps {
  store: AppStore;
  remote: string;
  remoteType?: string;
  value: string;
  label: string;
  mode: 'crypt' | 'mount';
  placeholder?: string;
  disabled?: boolean;
  onInput: (value: string) => void;
}

export function RemotePathField(props: RemotePathFieldProps) {
  const inputId = createUniqueId();
  const [pickerOpen, setPickerOpen] = createSignal(false);
  let input!: HTMLInputElement;
  let browseButton: HTMLButtonElement | undefined;

  const cache = untrack(() => props.store.browserCache);
  const connected = createMemo(() => props.store.snapshot()?.daemon.state === 'running');
  const scope = () => props.store.daemonScope();
  const sessionKey = () => props.store.browserSession().key;
  const target = createMemo<{ remote: string; scope: DaemonScope; key: string } | false>(() => {
    const currentScope = scope();
    const key = sessionKey();
    return props.mode === 'crypt' && connected() && currentScope && key && props.remote
      ? { remote: props.remote, scope: currentScope, key: `${key}\0${props.remote}` }
      : false;
  }, false, {
    equals: (prev, next) => (prev === false && next === false) || (prev !== false && next !== false && prev.key === next.key),
  });

  const featuresRequest = createBrowserRequest({
    key: (item: { remote: string; scope: DaemonScope; key: string }) => item.key,
    peek: ({ remote }) => cache.peekRemoteFeatures(remote),
    fetch: ({ remote, scope: currentScope }, force, signal) => cache.loadRemoteFeatures(
      remote, () => window.api.remoteFeatures(currentScope, remote), { force, signal },
    ),
  }, () => true);

  createEffect(() => { void featuresRequest.load(target()); });

  const features = () => featuresRequest.current(target())?.value;
  const requiresBucket = () => features()?.requiresBucket ?? false;
  const requireSubfolder = () => props.mode === 'crypt' && requiresBucket();
  const validationError = () => props.mode === 'crypt' && props.remote ? validateTypedRemotePath(props.value, requireSubfolder()) : null;
  const syntaxError = () => props.mode === 'crypt' && props.value ? validateTypedRemotePath(props.value, false) : null;
  const canBrowse = () => !props.disabled && !!props.remote && connected();
  const effectivePlaceholder = () => requireSubfolder()
    ? 'Bucket or share required (e.g. share/vault)'
    : (props.placeholder ?? 'Remote root');

  createEffect(() => {
    if (!input) return;
    input.setCustomValidity(validationError() ?? '');
  });

  return (
    <div class="field">
      <label for={inputId}>{props.label}</label>
      <div class="input-group">
        <input ref={input} id={inputId} class="path" placeholder={effectivePlaceholder()} required={requireSubfolder()}
          disabled={props.disabled} value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)} />
        <button ref={browseButton} type="button" class="button input-addon"
          aria-label={`Browse ${props.label.toLowerCase()}`} disabled={!canBrowse()}
          onClick={() => setPickerOpen(true)}>
          <FolderOpen size={14} aria-hidden="true" /> Browse
        </button>
      </div>
      <Show when={syntaxError()} fallback={
        <Show when={requireSubfolder()}>
          <small class="field-hint">This remote requires a bucket or share subfolder.</small>
        </Show>
      }>{(error) => <small class="danger-text" role="alert">{error()}</small>}</Show>
      <Show when={pickerOpen() && props.remote}>
        <RemoteFolderPicker store={props.store} remote={props.remote} remoteType={props.remoteType}
          initialPath={props.value} mode={props.mode} focusFallback={() => browseButton}
          select={(path) => { props.onInput(path); setPickerOpen(false); }}
          close={() => setPickerOpen(false)} />
      </Show>
    </div>
  );
}
