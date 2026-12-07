import { createMemo, Show, untrack } from 'solid-js';
import { createStore } from 'solid-js/store';
import { Copy } from 'lucide-solid';
import type { CryptDraft, RemoteSummary } from '@shared/types';
import { useAction } from '../lib/actions';
import { remoteOptions } from '../lib/remotes';
import { ProviderIcon } from './ProviderIcon';
import { RemoteConfigStep, useRemoteConfiguration } from './RemoteConfigStep';
import { newRemoteNameProblem, RemoteNameField } from './RemoteNameField';
import { RemotePathField } from './RemotePathField';
import { Drawer, Feedback, FormActions, SecretInput, Select, Segmented, Toggle } from './ui';
import type { AppStore } from '../store';

const CIPHER_MODES = ['standard', 'obfuscate', 'off'] as const;
const VAULT_SECRET_BITS = 256;

export function CryptDrawer(props: { store: AppStore; remotes: RemoteSummary[]; template?: RemoteSummary; target?: string; close: () => void; saved: (remote: string, mount: boolean) => void }) {
  function templateSettings(remote?: RemoteSummary) {
    const firstTarget = props.target ?? props.remotes[0]?.name ?? '';
    const savedTarget = remote?.targetPath != null && remote.targetRemote;
    return {
      template: remote?.name, targetRemote: remote ? savedTarget || '' : firstTarget,
      targetPath: remote?.targetPath ?? '', password: '', salt: '',
      filenameEncryption: CIPHER_MODES.find((mode) => mode === remote?.filenameEncryption) ?? 'standard',
      directoryNameEncryption: remote?.directoryNameEncryption ?? true,
    };
  }
  const [draft, setDraft] = createStore<CryptDraft & { mount: boolean }>({
    name: '', mount: false, ...untrack(() => templateSettings(props.template)),
  });
  const templates = () => props.remotes.filter((remote) => remote.isCrypt && remote.source === 'file');
  const secretHint = () => draft.template ? 'Leave blank to reuse the saved value' : undefined;
  const { action, configuration, save: writeConfig } = useRemoteConfiguration(() => props.saved(draft.name, draft.mount));
  const tools = useAction();
  const selectedRemote = () => props.remotes.find(({ name }) => name === draft.targetRemote);
  const hasTarget = () => !!selectedRemote();
  const nameProblem = createMemo(() => newRemoteNameProblem(props.store, draft.name));

  async function save() {
    if (configuration() || !hasTarget() || nameProblem()) return;
    const { mount: _mount, ...vault } = draft;
    await writeConfig(() => window.api.createCryptRemote(vault));
  }

  function generate(key: 'password' | 'salt') {
    void tools.run(async () => setDraft(key, await window.api.generateSecret(VAULT_SECRET_BITS)));
  }

  return (
    <Drawer title="Wrap with encryption" description="Create a vault backed by an existing remote." busy={action.pending()} close={props.close}>
      <form class="form-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <fieldset disabled={action.pending() || !!configuration()}>
          <Show when={templates().length}>
            <label class="field">Template vault
              <Select label="Template vault" disabled={tools.pending()} value={draft.template ?? ''} options={[{ value: '', label: 'Start from scratch' }, ...remoteOptions(templates())]}
                onChange={(name) => setDraft(templateSettings(templates().find((remote) => remote.name === name)))} />
            </label>
          </Show>
          <label class="field">Storage remote
            <span class="row provider-select">
              <Show when={selectedRemote()}>{(remote) => <ProviderIcon type={remote().type} size="sm" />}</Show>
              <Select label="Storage remote" value={hasTarget() ? draft.targetRemote : ''}
                options={remoteOptions(props.remotes)} placeholder="Choose a remote" onChange={(value) => setDraft('targetRemote', value)} />
            </span>
          </label>
          <RemotePathField store={props.store} remote={hasTarget() ? draft.targetRemote : ''}
            remoteType={selectedRemote()?.type} value={draft.targetPath}
            label="Storage subfolder" mode="crypt" disabled={action.pending() || !!configuration()}
            onInput={(value) => setDraft('targetPath', value)} />
          <RemoteNameField label="Vault name" name="vaultName" value={draft.name} problem={nameProblem()} onInput={(value) => setDraft('name', value)} />
          <SecretInput label="Vault password" value={draft.password} required={!draft.template} placeholder={secretHint()} onInput={(value) => setDraft('password', value)}>
            <button type="button" class="button input-addon" aria-label="Generate password" title={`Generate ${VAULT_SECRET_BITS}-bit password`}
              disabled={tools.pending()} onClick={() => generate('password')}>Generate</button>
            <button type="button" class="button input-addon" aria-label="Copy password" title="Copy password"
              disabled={!draft.password || tools.pending()} onClick={() => void tools.run(
                () => untrack(() => navigator.clipboard.writeText(draft.password)), 'Password copied.')}><Copy size={14} aria-hidden="true" /></button>
          </SecretInput>
          <SecretInput label="Salt (optional)" value={draft.salt ?? ''} placeholder={secretHint()} onInput={(value) => setDraft('salt', value)}>
            <button type="button" class="button input-addon" aria-label="Generate salt" title={`Generate ${VAULT_SECRET_BITS}-bit salt`}
              disabled={tools.pending()} onClick={() => generate('salt')}>Generate</button>
            <button type="button" class="button input-addon" aria-label="Copy salt" title="Copy salt"
              disabled={!draft.salt || tools.pending()} onClick={() => void tools.run(
                () => untrack(() => navigator.clipboard.writeText(draft.salt ?? '')), 'Salt copied.')}><Copy size={14} aria-hidden="true" /></button>
          </SecretInput>
          <p class="banner">{draft.template ? 'Leave password and salt blank to reuse the template credentials. Files encrypted with the original credentials need those same credentials to open.' :
            'Save the password and any salt somewhere safe. You’ll need them to recover the vault.'}</p>
          <div class="setting-row"><span>Filename encryption</span>
            <Segmented label="Filename encryption" options={CIPHER_MODES} value={draft.filenameEncryption} onChange={(value) => setDraft('filenameEncryption', value)} />
          </div>
          <Toggle label="Encrypt directory names" checked={draft.directoryNameEncryption} onChange={(value) => setDraft('directoryNameEncryption', value)} />
          <Toggle label="Also create mount profile" checked={draft.mount} onChange={(value) => setDraft('mount', value)} />
          <Show when={draft.mount}><p class="secondary">Choose the local mount point after creating the vault.</p></Show>
        </fieldset>
        <Feedback action={tools} />
        <Show when={configuration()} fallback={
          <>
            <Feedback action={action} />
            <FormActions label="Create vault" busy={action.pending()} disabled={tools.pending() || !hasTarget() || !!nameProblem()} close={props.close} />
          </>
        }>{(step) => <RemoteConfigStep configuration={step()} action={action} save={writeConfig} close={props.close} />}</Show>
      </form>
    </Drawer>
  );
}
