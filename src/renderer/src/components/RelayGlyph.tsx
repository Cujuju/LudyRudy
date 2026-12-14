import { createUniqueId, For } from 'solid-js';
import type { Page } from './Sidebar';

/** Cyan (a) and violet (b) gradients from the app icon; stop colours come from sidebar-icons.css per scheme. */
type Gradient = 'a' | 'b';
const GRADIENT_STOPS = [0, 0.5, 1] as const;

/** Slanted shapes cut from the app icon's strokes, on a 24-unit grid. */
const GLYPHS: Record<Page, readonly (readonly [path: string, gradient: Gradient])[]> = {
  Dashboard: [['M5 4h6l-1 8H4Z', 'a'], ['M13 4h7l-1 4h-7Z', 'b'], ['M5 14h6l-1 6H4Z', 'b'], ['M13 10h6l-1.5 10h-6Z', 'a']],
  Storage: [['M6 4.5h14l-2 3.5H4Z', 'a'], ['M6 10.25h14l-2 3.5H4Z', 'b'], ['M6 16h14l-2 3.5H4Z', 'b']],
  Browser: [['M3 5h6.5l2 2.5H21l-1.5 4H3Z', 'b'], ['M6 11h16l-3 8.5H3Z', 'a']],
  Transfers: [['M3 6.5h12V3.5l5.5 4.75L15 13v-3H3Z', 'a'], ['M21 14H9v-3l-5.5 4.75L9 20.5v-3h12Z', 'b']],
  Logs: [['M5 4h15l-1.5 3.5H3.5Z', 'a'], ['M5 10.25h10l-1.5 3.5H3.5Z', 'b'], ['M5 16.5h13l-1.5 3.5H3.5Z', 'b']],
  Settings: [
    ['M12 2.5l8.5 4.75v9.5L12 21.5l-8.5-4.75v-9.5Z M12 8.25a3.75 3.75 0 1 0 0 7.5a3.75 3.75 0 1 0 0-7.5Z', 'b'],
    ['M10.4 12a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0 -3.2 0Z', 'a'],
  ],
};

/** Gradient direction per fill, in each shape's bounding box. */
const DIRECTION: Record<Gradient, { x2: string; y2: string }> = { a: { x2: '0', y2: '1' }, b: { x2: '1', y2: '.4' } };

export function RelayGlyph(props: { page: Page }) {
  const id = createUniqueId();
  return (
    <svg class="relay-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <For each={['a', 'b'] as const}>{(gradient) => (
          <linearGradient id={`${id}-${gradient}`} x1="0" y1="0" {...DIRECTION[gradient]}>
            <For each={GRADIENT_STOPS}>{(offset, index) => (
              <stop offset={offset} style={{ 'stop-color': `var(--relay-${gradient}${index()})` }} />
            )}</For>
          </linearGradient>
        )}</For>
      </defs>
      <For each={GLYPHS[props.page]}>{([path, gradient]) => <path d={path} fill={`url(#${id}-${gradient})`} fill-rule="evenodd" />}</For>
    </svg>
  );
}
