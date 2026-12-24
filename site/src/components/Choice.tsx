import { For } from 'solid-js';

/** One-of-many control, matching the app's segmented buttons. */
export function Choice<T extends string>(props: {
  label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  return (
    <div class="choice" role="group" aria-label={props.label}>
      <span>{props.label}</span>
      <For each={props.options}>{(option) => (
        <button type="button" aria-pressed={props.value === option.value} onClick={() => props.onChange(option.value)}>{option.label}</button>
      )}</For>
    </div>
  );
}
