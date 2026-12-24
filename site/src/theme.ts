import { createEffect, createSignal } from 'solid-js';
import { resolveTheme, themeTokens } from '@shared/themes';

/** Theme shown in the app's dark screenshots. */
const HOUSE_THEME = 'tonal';

const [themeId, setThemeId] = createSignal(HOUSE_THEME);
export { setThemeId };
export const theme = () => resolveTheme(themeId(), true);

/** Colour at 0–1 along the current theme's thread spectrum. */
export function threadColor(position: number): string {
  const { green, accentLight, accent, redLight, amber } = theme().palette;
  const spools = [green, accentLight, accent, redLight, amber];
  const at = Math.min(1, Math.max(0, position)) * (spools.length - 1);
  const index = Math.min(spools.length - 2, Math.floor(at));
  return `color-mix(in oklab, ${spools[index]}, ${spools[index + 1]} ${((at - index) * 100).toFixed(1)}%)`;
}

export function applyTheme(): void {
  createEffect(() => {
    const root = document.documentElement;
    for (const [token, value] of Object.entries(themeTokens(theme()))) root.style.setProperty(token, value);
    root.style.colorScheme = theme().scheme;
    root.dataset.scheme = theme().scheme;
  });
}
