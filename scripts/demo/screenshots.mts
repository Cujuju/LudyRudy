/** `pnpm screenshots`: captures the demo app into docs/images/<shot>-<scheme>.png for the README. `pnpm release promote` refreshes them. */

import { resolve } from 'node:path';
import { captureScreenshots as capture, type Cdp, until } from '@cujuju/electron-demo-screenshots';
import { DEMO_WINDOW } from './fixtures.mts';
import { DARK_THEME, launchDemo } from './launch.mts';
import { openPage, type PAGES } from './pages.mts';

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
const SCHEMES = [{ scheme: 'dark', theme: DARK_THEME }, { scheme: 'light', theme: 'light' }];

async function openSection(cdp: Cdp, section: string, abort: () => string | null) {
  const name = JSON.stringify(section);
  await cdp.eval(`[...document.querySelectorAll('.settings-nav .nav-btn')].find((b) => b.textContent.trim() === ${name}).click()`);
  await until(`${section} settings`, async () => (await cdp.eval<boolean>(`document.querySelector('.settings-content h2')?.textContent === ${name}`)) || null, abort);
}

export function captureScreenshots() {
  return capture({
    viewport: DEMO_WINDOW,
    outDir: resolve(import.meta.dirname, '../../docs/images'),
    shots: SHOTS,
    schemes: SCHEMES,
    launch: (debuggingPort, { theme }) => launchDemo({ theme, debuggingPort, daemonPort: DAEMON_PORT }),
    async open(page, shot, app) {
      await openPage(page, shot.page, app.exitReason);
      if (shot.section) await openSection(page, shot.section, app.exitReason);
    },
  });
}
