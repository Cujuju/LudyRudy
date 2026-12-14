import { createSignal, Show, untrack } from 'solid-js';
import { Feedback } from './ui';
import type { RemoteQuota, RemoteSummary } from '@shared/types';
import { ProviderIcon } from './ProviderIcon';
import { Quota } from './Quota';
import { useAction } from '../lib/actions';
import { providerName, storageProvider } from '../lib/remotes';

export function StorageSummary(props: { remote: RemoteSummary; remotes: readonly RemoteSummary[] }) {
  return (
    <div class="compact-ledger">
      <div class="ledger-heading">
        <div class="row">
          <ProviderIcon type={props.remote.type} />
          <strong>{props.remote.name}</strong>
          <Show when={props.remote.isCrypt}><span class="chip encrypted">Encrypted</span></Show>
        </div>
      </div>
      <Show when={props.remote.config.remote} fallback={<span class="secondary">{providerName(props.remote.type)}</span>}>
        {(target) => <span class="row path secondary selectable">
          <ProviderIcon type={storageProvider(props.remote, props.remotes)} size="sm" />{target()}
        </span>}
      </Show>
      <StorageQuota remote={props.remote} />
    </div>
  );
}

export function StorageQuota(props: { remote: RemoteSummary; title?: string }) {
  const [quota, setQuota] = createSignal<RemoteQuota>();
  const action = useAction();
  return (
    <div class="storage-quota">
      <Show when={!quota()}>
        <button type="button" class="text-button" disabled={action.pending()} onClick={() => void action.run(async () => {
          setQuota(await untrack(() => window.api.quota(props.remote.name)));
        })}>{action.pending() ? 'Loading…' : 'Check quota'}</button>
      </Show>
      <Show when={quota()}>{(value) =>
        <Quota value={value()} title={props.title} label={`${props.remote.name} storage used`} />
      }</Show>
      <Feedback action={action} />
    </div>
  );
}
