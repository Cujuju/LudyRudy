import { until, type Cdp } from '@cujuju/electron-demo-screenshots';

// Input.dispatchKeyEvent modifier bit for Shift.
export const CDP_SHIFT_MODIFIER = 8;

export function createSmokeDriver(page: Cdp, abort: () => string | null) {
  const click = async (label: string, scope = 'main') => {
    const clicked = await page.eval<boolean>(`(() => {
      const element = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((button) =>
        !button.disabled && (button.getAttribute('aria-label') === ${JSON.stringify(label)} || button.textContent.trim() === ${JSON.stringify(label)}));
      element?.click();
      return !!element;
    })()`);
    if (!clicked) throw new Error(`Missing enabled button "${label}" in "${scope}".`);
  };
  const input = (selector: string, value: string) => page.eval(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const contains = (label: string, scope = 'main') => until(label, async () => (await page.eval<boolean>(
    `document.querySelector(${JSON.stringify(scope)})?.textContent.includes(${JSON.stringify(label)})`,
  )) || null, abort);
  const keyCodes = { Escape: 27, Tab: 9, Enter: 13, ArrowLeft: 37 };
  const key = async (name: keyof typeof keyCodes, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      const text = name === 'Enter' && type === 'keyDown' ? '\r' : undefined;
      await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, text, windowsVirtualKeyCode: keyCodes[name], modifiers });
    }
  };
  const escape = () => key('Escape');
  return { page, abort, click, input, contains, key, escape };
}

export type SmokeDriver = ReturnType<typeof createSmokeDriver>;
