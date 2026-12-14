import { Show } from 'solid-js';
import type { RemoteQuota } from '@shared/types';
import { formatBytes } from '../lib/format';
import { Progress } from './ui';

export function Quota(props: { value: RemoteQuota; label?: string; title?: string; inline?: boolean }) {
  const valid = () => props.value.total !== null && props.value.total > 0 && props.value.used !== null;
  return (
    <div class="quota" classList={{ 'quota-inline': props.inline }}>
      <Show when={valid()} fallback={
        <span class="secondary">{props.value.free !== null ? `${formatBytes(props.value.free)} free` : 'Storage quota unavailable'}</span>
      }>
        <Show when={props.title}>{(title) =>
          <div class="quota-caption"><strong>{title()}</strong><span>{Math.round(props.value.used! / props.value.total! * 100)}% used</span></div>
        }</Show>
        <Show when={!props.title && !props.inline}>
          <div class="quota-caption"><span>{formatBytes(props.value.used)} used</span><span>{formatBytes(props.value.total)} total</span></div>
        </Show>
        <Progress label={props.label ?? 'Storage used'} value={props.value.used!} total={props.value.total!} />
        <Show when={props.title || props.inline}>
          <span class="secondary">{formatBytes(props.value.used)} / {formatBytes(props.value.total)}</span>
        </Show>
      </Show>
    </div>
  );
}
