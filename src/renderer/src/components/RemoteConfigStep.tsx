import { createSignal, createUniqueId, Show } from 'solid-js';
import type { PendingRemoteConfig, RemoteConfigResult } from '@shared/types';
import { useAction } from '../lib/actions';
import { configStepCopy, type SignInState, type StepAction } from '../lib/configStep';
import { Feedback } from './ui';

export function useRemoteConfiguration(done: () => void) {
  const action = useAction();
  const [configuration, setConfiguration] = createSignal<Exclude<RemoteConfigResult, { state: 'complete' }>>();

  async function save(write: () => Promise<RemoteConfigResult>) {
    await action.run(async () => {
      const result = await write();
      if (result.state === 'complete') done();
      else setConfiguration(result);
    });
  }

  return { action, configuration, setConfiguration, save };
}

export function RemoteConfigStep(props: {
  configuration: Exclude<RemoteConfigResult, { state: 'complete' }>;
  action: ReturnType<typeof useAction>;
  save: (write: () => Promise<RemoteConfigResult>) => Promise<void>;
  close: () => void;
  edit?: () => void;
  signIn?: SignInState;
}) {
  const titleId = createUniqueId();
  const pending = () => props.configuration.state === 'pending' ? props.configuration : undefined;
  const copy = () => {
    const step = pending();
    return step && configStepCopy(step.question, { editing: !!props.edit, signIn: props.signIn ?? 'fresh' });
  };
  const run = (choice: StepAction) => {
    const step = pending();
    if (choice.kind === 'edit') props.edit?.();
    else if (step) void props.save(() => window.api.continueRemoteConfig(step.id, step.question === 'shared-client'));
  };
  const actionButton = (choice: StepAction, primary: boolean) => (
    <button type="button" class="button" classList={{ primary }} disabled={props.action.pending()} onClick={() => run(choice)}>{choice.label}</button>
  );
  return (
    <div class="form-stack">
      <Show when={props.configuration.state === 'incomplete' && props.configuration.message}>{(message) => (
        <p class="banner error" role="alert">{message()}</p>
      )}</Show>
      <Show when={copy()}>{(item) => (
        <section class="config-step" role="status" aria-labelledby={titleId}>
          <strong id={titleId}>{item().title}</strong>
          <p class="secondary">{item().body}</p>
        </section>
      )}</Show>
      <Feedback action={props.action} />
      <div class="form-actions">
        <button type="button" class="button" disabled={props.action.pending()} onClick={() => props.close()}>Close</button>
        <Show when={copy()} fallback={
          <Show when={props.edit}>
            <button type="button" class="button" disabled={props.action.pending()} onClick={() => props.edit?.()}>Edit settings</button>
          </Show>
        }>{(item) => <>
          <Show when={item().secondary}>{(choice) => actionButton(choice(), false)}</Show>
          {actionButton(item().primary, true)}
        </>}</Show>
      </div>
    </div>
  );
}
