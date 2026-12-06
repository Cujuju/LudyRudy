import { createEffect, createMemo, createSignal, createUniqueId, For, Match, Show, Switch, untrack } from 'solid-js';
import { createStore, produce, unwrap } from 'solid-js/store';
import { FolderOpen } from 'lucide-solid';
import { CACHE_AGE_PRESETS, CACHE_SIZE_PRESETS, MOUNT_OPTION_CATALOG, type MountOption, type MountOptionMap, type MountOptionValue } from '@shared/mountOptions';
import { VFS_CACHE_MODES, type DaemonStatus, type MountProfile, type RemoteSummary } from '@shared/types';
import { defaultProfileMountType, mountTypeAvailable, NFS_MOUNT } from '@shared/mountCapabilities';
import { useNativePicker } from '../lib/actions';
import { remoteOptions } from '../lib/remotes';
import { daemonHostLabel } from '../lib/platform';
import { getDaemonScope, type AppStore } from '../store';
import { ProviderIcon } from './ProviderIcon';
import { RemotePathField } from './RemotePathField';
import { Drawer, Feedback, FormActions, Select, Segmented, Toggle } from './ui';

type MountDraft = Parameters<typeof window.api.saveMountProfile>[1];
const OPTION_GROUP_NAMES = { mount: 'Mount', vfs: 'VFS' };
const TRISTATE_VALUES = ['true', 'false'] as const;
const CUSTOM_PRESET = 'custom';
const DRIVE_ROOT = /^[a-z]:[\\/]?$/i;

function CachePicker(props: {
  label: string; presets: readonly { value: string; label: string }[]; value: string; placeholder: string;
  onChange: (value: string) => void;
}) {
  const id = createUniqueId();
  const [custom, setCustom] = createSignal(untrack(() => !props.presets.some(({ value }) => value === props.value)));
  const options = () => [...props.presets, { value: CUSTOM_PRESET, label: 'Custom…' }];
  return (
    <div class="field">
      <label for={id}>{props.label}</label>
      <Select id={id} label={props.label} value={custom() ? CUSTOM_PRESET : props.value} options={options()} onChange={(selected) => {
        setCustom(selected === CUSTOM_PRESET);
        props.onChange(selected === CUSTOM_PRESET ? '' : selected);
      }} />
      <Show when={custom()}>
        <input aria-label={`Custom ${props.label.toLowerCase()}`} required placeholder={props.placeholder} value={props.value}
          onInput={(event) => props.onChange(event.currentTarget.value)} />
      </Show>
    </div>
  );
}

function isDecimalInteger(option: MountOption): boolean {
  return option.type === 'int' && option.format !== 'octal';
}

function initialOptionValue(option: MountOption): MountOptionValue {
  if (option.type === 'bool') return true;
  if (option.type === 'tristate') return 'true';
  if (option.format === 'id') return '';
  return isDecimalInteger(option) ? Number(option.defaultValue) : option.defaultValue;
}

function OptionEditor(props: { option: MountOption; value: MountOptionValue | undefined; onChange: (value: MountOptionValue) => void }) {
  const integer = () => isDecimalInteger(props.option);
  return (
    <Switch>
      <Match when={props.option.type === 'bool'}>
        <Toggle label={props.option.flag} hideLabel checked={props.value === true} onChange={props.onChange} />
      </Match>
      <Match when={props.option.type === 'tristate'}>
        <Segmented label={props.option.flag} options={TRISTATE_VALUES} value={props.value === 'false' ? 'false' : 'true'} onChange={props.onChange} />
      </Match>
      <Match when={true}>
        <input aria-label={props.option.flag} class="path" type={integer() ? 'number' : 'text'}
          min={integer() ? 0 : undefined} required={props.option.type !== 'string'}
          inputmode={props.option.format === 'octal' ? 'numeric' : undefined}
          placeholder={String(props.option.defaultValue)} value={String(props.value ?? '')}
          onInput={(event) => props.onChange(integer() && event.currentTarget.value !== '' ? event.currentTarget.valueAsNumber : event.currentTarget.value)} />
      </Match>
    </Switch>
  );
}

function AdvancedOptions(props: {
  mount?: MountOptionMap; vfs?: MountOptionMap; platform?: string | null;
  onChange: (option: MountOption, value: MountOptionValue | undefined) => void;
}) {
  const id = createUniqueId();
  const value = (option: MountOption) => props[option.group]?.[option.key];
  const active = createMemo(() => MOUNT_OPTION_CATALOG.filter((option) => value(option) !== undefined));
  const available = createMemo(() => MOUNT_OPTION_CATALOG.filter((option) =>
    value(option) !== undefined || option.platforms === 'all' || option.platforms.some((system) => system === props.platform)));
  return (
    <div class="field">
      <label for={id}>Advanced options</label>
      <Select id={id} label="Advanced options" value="" placeholder="Add a mount or VFS option…"
        options={available().map((option) => ({
          value: option.flag,
          label: `${OPTION_GROUP_NAMES[option.group]} · ${option.flag} — ${option.description}`,
          disabled: value(option) !== undefined,
        }))}
        onChange={(selected) => {
          const option = available().find(({ flag }) => flag === selected);
          if (option && value(option) === undefined) props.onChange(option, initialOptionValue(option));
        }} />
      <Show when={active().length}>
        <ul class="flag-list">
          <For each={active()}>{(option) => (
            <li class="flag-row">
              <span><code class="path">{option.flag}</code><small class="secondary">{option.description}</small></span>
              <div class="row">
                <OptionEditor option={option} value={value(option)} onChange={(next) => props.onChange(option, next)} />
                <button type="button" class="icon-button" aria-label={`Remove ${option.flag}`} onClick={() => props.onChange(option, undefined)}>×</button>
              </div>
            </li>
          )}</For>
        </ul>
      </Show>
    </div>
  );
}

export function mountDraft(name: string, remote: string, cache: MountProfile['vfsCacheMode']): MountDraft {
  return { name, remote, remotePath: '', mountPoint: '', vfsCacheMode: cache, vfsCacheMaxAge: '', vfsCacheMaxSize: '',
    autoMount: false, readOnly: false, extraFlags: [] };
}

export function MountDrawer(props: {
  store: AppStore; profile?: MountProfile; remote?: string; remotes: RemoteSummary[]; cache: MountProfile['vfsCacheMode']; daemon?: DaemonStatus;
  backendAvailable: boolean; close: () => void;
}) {
  const scope = untrack(() => getDaemonScope(props.daemon));
  const [draft, setDraft] = createStore(untrack(() => {
    const initial = props.profile ?? mountDraft(props.remote ?? '', props.remote ?? props.remotes[0]?.name ?? '', props.cache);
    return { ...initial, mountOpts: { ...initial.mountOpts }, vfsOpts: { ...initial.vfsOpts } };
  }));
  const [flags, setFlags] = createSignal(untrack(() => draft.extraFlags.join('\n')));
  const showRawFlags = untrack(() => draft.extraFlags.length > 0);
  const action = useNativePicker();
  const selectedRemote = () => props.remotes.find(({ name }) => name === draft.remote);
  const platform = () => props.daemon?.hostPlatform;
  const selectedMountType = () => draft.mountType ?? (props.profile ? undefined : defaultProfileMountType(props.daemon, props.backendAvailable));
  const cannotSave = () => (!draft.id && !scope) || !draft.remote || !platform() || (!props.profile && props.daemon?.mountTypes != null
    && !mountTypeAvailable(props.daemon, props.backendAvailable, selectedMountType()));
  const remotes = createMemo(() => {
    const options = remoteOptions(props.remotes);
    if (draft.remote && !options.some(({ value }) => value === draft.remote)) {
      options.push({ value: draft.remote, label: `${draft.remote} (unavailable)` });
    }
    return options;
  });
  const mountTypes = createMemo(() => {
    const types = props.daemon?.mountTypes;
    const selected = selectedMountType();
    const options = ['', ...(types ?? [])];
    if (selected && !options.includes(selected)) options.push(selected);
    return options.map((value) => {
      const label = value === NFS_MOUNT ? 'NFS (built-in)' : value || 'Daemon default';
      const disabled = types != null && !mountTypeAvailable(props.daemon, props.backendAvailable, value || undefined);
      return { value, label: disabled ? `${label} (unavailable)` : label, disabled };
    });
  });
  const mountPointId = createUniqueId();
  const mountPointHint = () => platform() === 'win32' ? 'e.g. X:\\ or C:\\Mounts\\vault' : platform() ? 'e.g. /mnt/vault' : undefined;
  // Drive letters are enumerated on this machine, so only offer them for the local managed daemon.
  // Memoized so telemetry snapshots do not re-enumerate drives and rebuild open options.
  const offerDriveLetters = createMemo(() => props.daemon?.mode === 'managed' && platform() === 'win32');
  const [freeDrives, setFreeDrives] = createSignal<string[]>([]);
  createEffect(() => {
    if (offerDriveLetters()) window.api.unusedDriveLetters().then(setFreeDrives, () => setFreeDrives([]));
  });
  const selectedDrive = () => DRIVE_ROOT.test(draft.mountPoint) ? `${draft.mountPoint[0]?.toUpperCase()}:\\` : '';
  const driveOptions = createMemo(() => {
    const drives = new Set(freeDrives());
    if (selectedDrive()) drives.add(selectedDrive());
    return [...drives].sort().map((value) => ({ value, label: value.slice(0, 2) }));
  });

  async function save() {
    if (cannotSave()) return;
    if (await action.run(() => untrack(() => {
      const { configId: _, ...payload } = unwrap(draft) as MountDraft & Partial<Pick<MountProfile, 'configId'>>;
      return window.api.saveMountProfile(scope, { ...payload, name: draft.name.trim(), mountType: selectedMountType(),
        extraFlags: flags().split('\n').map((flag) => flag.trim()).filter(Boolean) });
    }))) props.close();
  }

  function changeOption(option: MountOption, value: MountOptionValue | undefined) {
    const field = option.group === 'mount' ? 'mountOpts' : 'vfsOpts';
    setDraft(field, produce((options) => {
      if (value === undefined) delete options[option.key];
      else options[option.key] = value;
    }));
  }

  return (
    <Drawer title={props.profile ? 'Edit mount profile' : 'New mount profile'} description="Connect a remote folder to a local drive."
      busy={action.pending()} close={props.close}>
      <form class="form-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <fieldset disabled={action.pending()}>
          <label class="field">Profile name<input required value={draft.name} onInput={(event) => setDraft('name', event.currentTarget.value)} /></label>
          <label class="field">Remote
            <span class="row provider-select">
              <Show when={selectedRemote()}>{(remote) => <ProviderIcon type={remote().type} size="sm" />}</Show>
              <Select label="Remote" value={draft.remote} options={remotes()}
                placeholder="Select a remote" onChange={(value) => setDraft('remote', value)} />
            </span>
          </label>
          <RemotePathField store={props.store} remote={selectedRemote()?.name ?? ''} remoteType={selectedRemote()?.type}
            value={draft.remotePath} label="Remote subfolder" mode="mount" disabled={action.pending()}
            onInput={(value) => setDraft('remotePath', value)} />
          <div class="field">
            <label for={mountPointId}>Mount point</label>
            <div class="input-group">
              <input id={mountPointId} class="path" placeholder={mountPointHint()} required value={draft.mountPoint}
                onInput={(event) => setDraft('mountPoint', event.currentTarget.value)} />
              <Show when={offerDriveLetters()}>
                <span class="drive-letter-select">
                  <Select label="Drive letter" value={selectedDrive()} options={driveOptions()} placeholder="Drive"
                    onChange={(drive) => setDraft('mountPoint', drive)} />
                </span>
              </Show>
              <Show when={props.daemon?.mode === 'managed'}>
                <button type="button" class="button input-addon" aria-label="Choose folder" onClick={() => void action.choose(() => window.api.pickDirectory(untrack(() => draft.mountPoint)), (path) => {
                  if (untrack(() => props.daemon?.mode) === 'managed') setDraft('mountPoint', path);
                })}><FolderOpen size={14} aria-hidden="true" /> Browse</button>
              </Show>
            </div>
            <small class="field-hint">{platform() ? `Path on ${daemonHostLabel(props.daemon)}` : 'Connect to rclone to verify the mount host.'}</small>
          </div>
          <div class="setting-row"><span>VFS cache mode</span>
            <Segmented label="VFS cache mode" options={VFS_CACHE_MODES} value={draft.vfsCacheMode ?? 'off'} onChange={(value) => setDraft('vfsCacheMode', value)} />
          </div>
          <div class="form-columns">
            <CachePicker label="Cache max size" presets={CACHE_SIZE_PRESETS} placeholder="e.g. 10G" value={draft.vfsCacheMaxSize}
              onChange={(value) => setDraft('vfsCacheMaxSize', value)} />
            <CachePicker label="Cache max age" presets={CACHE_AGE_PRESETS} placeholder="e.g. 24h" value={draft.vfsCacheMaxAge}
              onChange={(value) => setDraft('vfsCacheMaxAge', value)} />
          </div>
          <Toggle label="Read-only" checked={draft.readOnly} onChange={(value) => setDraft('readOnly', value)} />
          <Toggle label="Mount at daemon startup" checked={draft.autoMount} onChange={(value) => setDraft('autoMount', value)} />
          <label class="field">Mount type<Select label="Mount type" value={selectedMountType() ?? ''} options={mountTypes()}
            onChange={(value) => setDraft('mountType', value || undefined)} /></label>
          <AdvancedOptions mount={draft.mountOpts} vfs={draft.vfsOpts} platform={platform()} onChange={changeOption} />
          <details class="advanced" open={showRawFlags}>
            <summary>Raw FUSE / WinFsp flags</summary>
            <label class="field">Extra flags<textarea placeholder="One flag per line" value={flags()} onInput={(event) => setFlags(event.currentTarget.value)} /></label>
          </details>
        </fieldset>
        <Feedback action={action} />
        <FormActions label="Save profile" busy={action.pending()} disabled={cannotSave()} close={props.close} />
      </form>
    </Drawer>
  );
}
