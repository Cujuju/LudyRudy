import { createEffect, createUniqueId, Show } from 'solid-js';
import { DUPLICATE_REMOTE, remoteNameProblem } from '@shared/remoteName';
import type { AppStore } from '../store';

/** Why `name` can't be saved as a new remote, or undefined. Matches the main-process check. */
export function newRemoteNameProblem(store: AppStore, name: string): string | undefined {
  const snapshot = store.snapshot();
  const problem = remoteNameProblem(name, snapshot?.daemon.hostPlatform === 'win32');
  if (problem) return problem;
  return snapshot?.remotes.some((remote) => remote.name === name) ? DUPLICATE_REMOTE : undefined;
}

export function RemoteNameField(props: {
  label: string; name?: string; value: string; problem?: string; readonly?: boolean; onInput: (value: string) => void;
}) {
  const id = createUniqueId();
  let input!: HTMLInputElement;
  // Empty input is left to `required`, so the rule shows only once the user types.
  const shown = () => (props.readonly || !props.value ? undefined : props.problem);
  createEffect(() => input.setCustomValidity(props.readonly ? '' : props.problem ?? ''));
  return (
    <div class="field">
      <label for={id}>{props.label}</label>
      <input ref={input} id={id} name={props.name} value={props.value} readonly={props.readonly} required aria-invalid={!!shown()}
        aria-describedby={shown() ? `${id}-error` : undefined} onInput={(event) => props.onInput(event.currentTarget.value)} />
      <Show when={shown()}>{(problem) => <small id={`${id}-error`} class="danger-text" role="alert">{problem()}</small>}</Show>
    </div>
  );
}
