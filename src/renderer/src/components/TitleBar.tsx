import { Show, type JSX } from 'solid-js';
import { Copy, Minus, Square, X } from 'lucide-solid';
import { APP_NAME } from '@shared/app';
import { isMac } from '../lib/platform';

export function TitleBar(props: { maximized: boolean; children?: JSX.Element }) {
  const hasApi = () => typeof window !== 'undefined' && Boolean(window.api);
  return (
    <header class="titlebar" classList={{ mac: isMac }}>
      <div class="brand">
        <img src="./relay.svg" alt="" width="24" height="24" />
        <span class="wordmark" role="img" aria-label={APP_NAME} />
      </div>
      {props.children}
      <Show when={!isMac}>
        <div class="window-controls">
          <button type="button" aria-label="Minimize" disabled={!hasApi()} onClick={() => window.api?.minimize()}><Minus size={15} /></button>
          <button type="button" aria-label={props.maximized ? 'Restore' : 'Maximize'} disabled={!hasApi()} onClick={() => window.api?.toggleMaximize()}>
            <Show when={props.maximized} fallback={<Square size={13} />}><Copy size={13} /></Show>
          </button>
          <button type="button" class="window-close" aria-label="Close" onClick={() => (window.api ? window.api.closeWindow() : window.close())}><X size={16} /></button>
        </div>
      </Show>
    </header>
  );
}
