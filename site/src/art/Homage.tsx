import { For } from 'solid-js';
import { THEMES } from '@shared/themes';
import { setThemeId, theme } from '../theme';

/** After Albers: each app theme as nested squares of its own palette. Choosing one repaints the page. */
export function Homage() {
  return (
    <div class="homage" role="group" aria-label="Theme">
      <For each={THEMES}>{({ id, label, palette }) => (
        <button type="button" aria-pressed={theme().id === id} onClick={() => setThemeId(id)}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <rect width="100" height="100" fill={palette.surface} />
            <rect x="12" y="18" width="76" height="76" fill={palette.hover} />
            <rect x="24" y="36" width="52" height="52" fill={palette.accent} />
            <rect x="36" y="54" width="28" height="28" fill={palette.green} />
          </svg>
          {label}
        </button>
      )}</For>
    </div>
  );
}
