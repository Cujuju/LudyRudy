import { For } from 'solid-js';
import { ProviderIcon } from '@/components/ProviderIcon';
import { providerName } from '@shared/providers';

/** Providers named on the wall. The app itself lists every provider its rclone supports. */
const WALL = [
  'drive', 's3', 'dropbox', 'onedrive', 'b2', 'iclouddrive', 'protondrive', 'box', 'azureblob', 'googlecloudstorage',
  'mega', 'pcloud', 'googlephotos', 'storj', 'sftp', 'smb', 'webdav', 'seafile', 'zoho', 'kdrive', 'swift', 'internetarchive',
];

/** Donor-wall listing of storage providers. */
export function Collection() {
  return (
    <ul class="collection">
      <For each={WALL}>{(id) => <li><ProviderIcon type={id} />{providerName(id)}</li>}</For>
      <li>and every other provider in rclone</li>
    </ul>
  );
}
