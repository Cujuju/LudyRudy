import { Show, type JSX } from 'solid-js';
import { ArrowLeftRight, Plug } from 'lucide-solid';
import type { RemoteSummary } from '@shared/types';
import { storageProvider } from '../lib/remotes';
import { ProviderIcon } from './ProviderIcon';

export function VolumeConduit(props: { remoteLayout?: boolean; mountAction?: JSX.Element; mountMenu?: JSX.Element; browseAction?: JSX.Element; mountPoint?: string; spec: string; remote?: RemoteSummary; remotes: readonly RemoteSummary[] }) {
  return (
    <div class="conduit" classList={{ 'storage-conduit': props.remoteLayout }}>
      <div class="conduit-node">
        <ProviderIcon type={props.mountPoint ? 'local' : props.remote?.type ?? 'local'} />
        <div><span>{props.mountPoint ? 'Mount point' : 'Remote path'}</span><strong class="path selectable">{props.mountPoint || props.spec}</strong></div>
        {props.mountAction}{props.mountMenu}
      </div>
      <span class="conduit-rail" aria-hidden="true" />
      <div class="conduit-node conduit-cipher" classList={{ encrypted: !!props.remote?.isCrypt }}>
        <Show when={props.remote?.isCrypt} fallback={<Show when={props.remoteLayout} fallback={<Plug size={16} aria-hidden="true" />}><ArrowLeftRight size={16} aria-hidden="true" /></Show>}><ProviderIcon type="crypt" /></Show>
        <div><Show when={props.remoteLayout}><span>Access</span></Show><strong>{props.remote?.isCrypt ? 'Encrypted' : 'Direct'}</strong>
          <Show when={!props.remoteLayout && props.remote?.filenameEncryption}><span>{props.remote?.filenameEncryption} filenames</span></Show>
          <Show when={props.remoteLayout && props.remote?.filenameEncryption}><small class="cipher-details">{props.remote?.filenameEncryption} filenames<br />
            Directory names {props.remote?.directoryNameEncryption ? 'encrypted' : 'visible'}</small></Show>
        </div>
      </div>
      <span class="conduit-rail" aria-hidden="true" />
      <div class="conduit-node">
        <ProviderIcon type={storageProvider(props.remote, props.remotes)} />
        <div><span>{props.remoteLayout || props.remote?.isCrypt ? 'Storage target' : 'Storage remote'}</span>
          <strong class="path selectable">{props.remote?.isCrypt ? props.remote.config.remote || 'Unavailable' : props.spec}</strong>
        </div>
        {props.browseAction}
      </div>
    </div>
  );
}
