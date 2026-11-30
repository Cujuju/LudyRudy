import { untrack } from 'solid-js';
import type { RemoteEntry } from '@shared/types';
import { editedRemotePath } from '@shared/remotePath';
import { Drawer, Feedback, FormActions } from '../components/ui';
import { useAction } from '../lib/actions';

export type Edit = { label: string; initial: string; entry?: RemoteEntry; submit: (path: string) => Promise<void> };

export function PathDialog(props: { edit: Edit; platform: string | null; close: () => void }) {
  const action = useAction();
  let input!: HTMLTextAreaElement;
  return (
    <Drawer title={props.edit.label} busy={action.pending()} close={props.close}>
      <form class="form-stack" onSubmit={(event) => {
        event.preventDefault();
        void action.run(() => untrack(() => {
          return props.edit.submit(editedRemotePath(input.value, props.edit.initial, props.platform));
        })).then((ok) => { if (ok) props.close(); });
      }}>
        <label class="field">Path on this remote<textarea ref={input} class="path" rows={2} required value={props.edit.initial}
          disabled={action.pending()} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} /></label>
        <Feedback action={action} />
        <FormActions label={props.edit.label} close={props.close} busy={action.pending()} />
      </form>
    </Drawer>
  );
}

export function DeleteDialog(props: { entry: RemoteEntry; remove: () => Promise<void>; close: () => void }) {
  const action = useAction();
  const question = () => props.entry.isDir ? `Delete ${props.entry.name} and everything inside it?` : `Delete ${props.entry.name}?`;
  return (
    <Drawer title="Delete" busy={action.pending()} close={props.close}>
      <form class="form-stack" onSubmit={(event) => {
        event.preventDefault();
        void action.run(props.remove);
      }}>
        <p class="file-delete-question">{question()}</p>
        <Feedback action={action} />
        <footer class="form-actions">
          <button type="button" class="button" disabled={action.pending()} onClick={() => props.close()}>Cancel</button>
          <button type="submit" class="button danger" disabled={action.pending()}>{action.pending() ? 'Working…' : 'Delete'}</button>
        </footer>
      </form>
    </Drawer>
  );
}
