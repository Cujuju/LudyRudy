import { createSignal, Show } from 'solid-js';
import { CircleAlert, ExternalLink, X } from 'lucide-solid';
import { useAction } from '../lib/actions';
import { readView, writeView } from '../lib/persisted';
import { Feedback } from './ui';

const DISMISSED_KEY = 'tips.driveSharedClient.dismissed';
const CLIENT_ID_GUIDE = 'https://rclone.org/drive/#making-your-own-client-id';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** Performance tip for Google Drive remotes that use rclone's shared OAuth client. */
export function DriveClientTip(props: { show: boolean }) {
  const [dismissed, setDismissed] = createSignal(readView(DISMISSED_KEY, false, isBoolean));
  const action = useAction();
  const dismiss = () => {
    setDismissed(true);
    writeView(DISMISSED_KEY, true);
  };
  return (
    <Show when={props.show && !dismissed()}>
      <div class="banner drive-tip" role="note">
        <CircleAlert size={15} />
        <details>
          <summary>Drive’s shared client ID can slow folder listings.</summary>
          This Google Drive remote uses rclone's shared client ID. Every rclone user shares its API quota, so Google
          rate-limits it and folder listings can stall. rclone is also retiring the shared client. Use your own client ID
          for faster listings.
        </details>
        <button type="button" class="text-button" onClick={() => void action.run(() => window.api.openExternal(CLIENT_ID_GUIDE))}>
          Create a client ID <ExternalLink size={13} aria-hidden="true" />
        </button>
        <button type="button" class="icon-button" aria-label="Dismiss Google Drive client tip" onClick={dismiss}><X size={16} /></button>
      </div>
      <Feedback action={action} />
    </Show>
  );
}
