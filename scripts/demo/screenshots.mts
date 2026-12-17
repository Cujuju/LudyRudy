/** `pnpm screenshots`: captures the demo app into docs/images/<shot>-<scheme>.png for the README. `pnpm release promote` refreshes them. */

import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Cdp, freePort, until } from './cdp.mts';
import { DEMO_WINDOW } from './fixtures.mts';
import { DARK_THEME, launchDemo } from './launch.mts';
import { openPage, type PAGES } from './pages.mts';

export const IMAGES_DIR = resolve(import.meta.dirname, '../../docs/images');
/** 1x regardless of display scaling, so images stay small in git history. */
const VIEWPORT = { ...DEMO_WINDOW, deviceScaleFactor: 1, mobile: false };
/** The README shows these; `section` opens a Settings section and must name its nav button. */
const SHOTS: readonly { name: string; page: (typeof PAGES)[number]; section?: string }[] = [
  { name: 'dashboard', page: 'Dashboard' },
  { name: 'storage', page: 'Storage' },
  { name: 'browser', page: 'Browser' },
  { name: 'transfers', page: 'Transfers' },
  { name: 'appearance', page: 'Settings', section: 'Appearance' },
];
/** rclone rcd's default port; a fixed port keeps the host label in the images stable between runs. */
const DAEMON_PORT = 5572;
/** Pixels hidden below the fold in the page's scroll areas. */
const OVERFLOW_JS = `Math.max(0, ...[...document.querySelectorAll('*')].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight))`;
const SCHEMES = [{ scheme: 'dark', theme: DARK_THEME }, { scheme: 'light', theme: 'light' }];

export async function captureScreenshots() {
  await mkdir(IMAGES_DIR, { recursive: true });
  const files: string[] = [];
  for (const { scheme, theme } of SCHEMES) files.push(...await captureScheme(scheme, theme));
  return files;
}

const settle = (cdp: Cdp) => cdp.eval('document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))');

async function openSection(cdp: Cdp, section: string, abort: () => string | null) {
  const name = JSON.stringify(section);
  await cdp.eval(`[...document.querySelectorAll('.settings-nav .nav-btn')].find((b) => b.textContent.trim() === ${name}).click()`);
  await until(`${section} settings`, async () => (await cdp.eval<boolean>(`document.querySelector('.settings-content h2')?.textContent === ${name}`)) || null, abort);
}

async function captureScheme(scheme: string, theme: string) {
  const port = await freePort();
  const app = await launchDemo({ theme, debuggingPort: port, daemonPort: DAEMON_PORT });
  const files: string[] = [];
  let page: Cdp | undefined;
  try {
    page = await Cdp.mainWindow(port, app.exitReason);
    await page.send('Emulation.setDeviceMetricsOverride', VIEWPORT);
    for (const shot of SHOTS) {
      await openPage(page, shot.page, app.exitReason);
      if (shot.section) await openSection(page, shot.section, app.exitReason);
      await settle(page);
      // Grow the window so a page taller than it shows whole.
      const height = DEMO_WINDOW.height + await page.eval<number>(OVERFLOW_JS);
      if (height > DEMO_WINDOW.height) {
        await page.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, height });
        await settle(page);
      }
      const { data } = await page.send<{ data: string }>('Page.captureScreenshot', {
        format: 'png', clip: { x: 0, y: 0, width: DEMO_WINDOW.width, height, scale: 1 }, captureBeyondViewport: true,
      });
      if (height > DEMO_WINDOW.height) await page.send('Emulation.setDeviceMetricsOverride', VIEWPORT);
      const path = resolve(IMAGES_DIR, `${shot.name}-${scheme}.png`);
      await writeFile(path, Buffer.from(data, 'base64'));
      files.push(path);
    }
    return files;
  } finally {
    page?.close();
    await app.close();
  }
}
