import { createSignal, ErrorBoundary, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import { App } from './App';
import { TitleBar } from './components/TitleBar';

export const PRELOAD_UNAVAILABLE_MESSAGE = 'The desktop bridge is unavailable. Reload LudyRudy to try again.';

export function formatErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message || 'An unexpected error occurred.';
}

export function reportRendererError(cause: unknown): void {
  console.error(cause);
  if (typeof globalThis.reportError === 'function') globalThis.reportError(cause);
}

export interface RootProps {
  renderApp?: (onInitialMaximized: (value: boolean) => void) => JSX.Element;
  onError?: (cause: unknown) => void;
}

function RendererError(props: { title: string; message: string; onReload: () => void }) {
  return (
    <main class="page" aria-label={props.title}>
      <div class="page-content">
        <div class="panel">
          <div class="section-header">
            <h1>{props.title}</h1>
            <button type="button" class="button primary" onClick={() => props.onReload()}>Reload</button>
          </div>
          <div class="empty">
            <div class="banner error" role="alert">
              <span class="selectable">{props.message}</span>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

function MissingBridgeFallback(props: { onError: (cause: unknown) => void; onReload: () => void }) {
  const missing = new Error(PRELOAD_UNAVAILABLE_MESSAGE);
  untrack(() => props.onError(missing));
  return <RendererError title="LudyRudy failed to start" message={missing.message} onReload={props.onReload} />;
}

export function Root(props: RootProps) {
  const [maximized, setMaximized] = createSignal(false);
  let maximizeUpdated = false;
  const api = () => (typeof window !== 'undefined' ? window.api : undefined);
  const applyInitialMaximized = (value: boolean) => { if (!maximizeUpdated) setMaximized(value); };
  const reload = () => window.location.reload();
  const report = (cause: unknown) => (props.onError ? props.onError(cause) : reportRendererError(cause));

  onMount(() => {
    const bridge = api();
    if (!bridge) return;
    const unsubscribe = bridge.onMaximized((value) => {
      maximizeUpdated = true;
      setMaximized(value);
    });
    onCleanup(unsubscribe);
  });

  return (
    <div class="shell">
      <Show when={api()} fallback={<><TitleBar maximized={maximized()} /><MissingBridgeFallback onError={report} onReload={reload} /></>}>
        <ErrorBoundary
          fallback={(cause) => {
            report(cause);
            return <><TitleBar maximized={maximized()} /><RendererError title="Something went wrong" message={formatErrorMessage(cause)} onReload={reload} /></>;
          }}
        >
          {props.renderApp ? props.renderApp(applyInitialMaximized) : <App maximized={maximized()} onInitialMaximized={applyInitialMaximized} />}
        </ErrorBoundary>
      </Show>
    </div>
  );
}
