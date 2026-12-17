import { MAX_VIRTUAL_HEIGHT_PX } from '../../src/renderer/src/lib/virtualRange.ts';
import { until } from '@cujuju/electron-demo-screenshots';
import type { launchDemo } from './launch.mts';
import { openPage } from './pages.mts';
import { CDP_SHIFT_MODIFIER, type SmokeDriver } from './smokeDriver.mts';

const fileList = '[role="region"][aria-label="File list"]';
type DemoDaemon = Awaited<ReturnType<typeof launchDemo>>['daemon'];

export async function verifyBrowser(
  { page, abort, click, contains, escape, input, key }: SmokeDriver, daemon: DemoDaemon,
) {
  await openPage(page, 'Browser', abort);
  if (!await page.eval(`document.querySelectorAll('.folder-tile').length === 4 &&
    document.querySelectorAll('.file-table [data-entry]').length === 1 &&
    !!document.querySelector('.file-table [data-entry="schedule.pdf"]')`)) throw new Error('List view duplicated folders or lost the file.');
  await click('New folder');
  await input('dialog textarea', 'Zebra');
  await click('Create folder', 'dialog[open]');
  await contains('Show all 5 folders', '.folder-shelf');
  await click('Show all 5 folders');
  await contains('Zebra', '.file-table');
  if (!await page.eval(`document.querySelectorAll('.file-table [data-entry]').length === 5 &&
    !document.querySelector('.folder-tile, .file-table [data-entry="schedule.pdf"]')`)) throw new Error('Folder overflow did not show all folders exactly once.');
  await click('Back to files');
  const placeholderVisible = await page.eval<boolean>(`(() => {
    const field = document.querySelector('input[aria-label="Filter filenames"]');
    const placeholder = getComputedStyle(field, '::placeholder');
    return placeholder.color === getComputedStyle(field).color && placeholder.opacity === '1' && placeholder.fontStyle === 'italic';
  })()`);
  if (!placeholderVisible) throw new Error('Browser placeholder did not use the readable input text color.');
  const minimumWindow = { width: 760, height: 520 };
  await page.send('Emulation.setDeviceMetricsOverride', { ...minimumWindow, deviceScaleFactor: 1, mobile: false });
  try {
    await until('compact inspector follows the file list', async () => (await page.eval<boolean>(`(() => {
      const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
      return bounds('.file-details').top >= bounds('.file-footer').bottom &&
        bounds('.file-footer').top >= bounds('.table-scroll').bottom;
    })()`)) || null, abort);
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
  await click('Grid view');
  await click('Photos', '.file-grid');
  await contains('gdrive:Photos', '.file-details');
  await click('Refresh');
  await until('refreshed grid selection', async () => (await page.eval<boolean>(`
    !document.querySelector('button[aria-label="Refresh"]').disabled &&
    document.querySelector('.file-grid [aria-pressed=true]')?.textContent === 'Photos'
  `)) || null, abort);
  await click('Open', '.file-details');
  await contains('reports.zip', '.file-grid');
  if (!await page.eval(`JSON.parse(localStorage.getItem('ludyrudy.view.browser.viewport')).path === 'Photos'`)) {
    throw new Error('Grid navigation did not persist the loaded directory.');
  }
  await click('Root', '.breadcrumbs');
  await contains('schedule.pdf', '.file-grid');
  await click('List view');
  await page.eval("document.querySelector('.file-table button.file-name').focus()");
  await key('Enter');
  if (!await page.eval("document.activeElement.matches('.file-details')")) throw new Error('Enter did not focus file details.');
  await contains('gdrive:schedule.pdf', '.file-details');
  await click('Documents');
  await contains('field-notes.txt');
  await click('New folder');
  const setPath = (value: string) => input('dialog textarea', value);
  await setPath('Documents/Smoke folder');
  await click('Create folder', 'dialog[open]');
  await contains('Smoke folder');
  await click('Details for Smoke folder', '.folder-shelf');
  await click('Rename or move', '.file-details');
  await setPath('Documents//./Renamed folder/');
  await page.eval("document.querySelector('dialog textarea').focus()");
  await key('Enter');
  await contains('Renamed folder');
  await click('Details for Renamed folder', '.folder-shelf');
  await click('Delete', '.file-details');
  await contains('and everything inside it?', 'dialog[open]');
  await escape();
  await until('Delete focus restored after Escape', async () => (await page.eval<boolean>(`
    document.activeElement?.matches('.file-details button[aria-label="Delete"]')
  `)) || null, abort);
  await key('Enter');
  await contains('and everything inside it?', 'dialog[open]');
  await page.eval("document.querySelector('dialog[open] button[type=submit]').focus()");
  await key('Enter');
  await until('folder deletion restores file-row focus', async () => (await page.eval<boolean>(`
    !document.querySelector('dialog[open], .folder-tile[data-entry="Documents/Renamed folder"]') &&
    document.activeElement?.matches('tr[data-entry="Documents/field-notes.txt"] button')
  `)) || null, abort);

  await click('Rename or move', '.file-details');
  daemon.replaceBrowserListing();
  await contains('new-root-file.txt');
  if (await page.eval("!!document.querySelector('dialog[open]')")) {
    throw new Error('A path dialog survived the remote config change.');
  }

  const deleteWithFailedRefresh = async (path: string, focused: string) => {
    const row = `tr[data-entry=${JSON.stringify(path)}]`;
    await page.eval(`document.querySelector(${JSON.stringify(`${row} button.file-name`)}).focus()`);
    await key('Enter');
    await page.eval(`document.querySelector('.file-details button[aria-label="Delete"]').focus()`);
    await key('Enter');
    await contains(`Delete ${path.split('/').at(-1)}?`, 'dialog[open]');
    daemon.failBrowserListingAfterDelete(path);
    await page.eval("document.querySelector('dialog[open] button[type=submit]').focus()");
    await key('Enter');
    await contains('rclone operations/list returned HTTP 500.', '.file-panel [role="alert"]');
    await until(`focus after deleting ${path} and receiving HTTP 500`, async () => (await page.eval<boolean>(`
      !document.querySelector(${JSON.stringify(`dialog[open], ${row}`)}) &&
      document.activeElement?.matches(${JSON.stringify(focused)})
    `)) || null, abort);
  };
  await deleteWithFailedRefresh('Documents/new-root-file.txt', 'tr[data-entry="Documents/field-notes.txt"] button');
  await deleteWithFailedRefresh('Documents/field-notes.txt', fileList);
  console.log('smoke: keyboard Delete + listing HTTP 500 focused the surviving row and the empty file list');
}

export async function verifyLargeBrowserListing(
  { page, abort, click, contains, key, input }: SmokeDriver, daemon: DemoDaemon,
) {
  const largeCount = 650_000;
  daemon.setLargeBrowserListing('Documents/Large listing', largeCount);
  await click('Refresh');
  await contains('Large listing');
  await click('Large listing');
  const firstFile = 'tr[aria-rowindex="2"] button.file-name';
  const lastRow = `tr[aria-rowindex="${largeCount + 1}"]`;
  await until('first row of 650,000 files', async () => (await page.eval<boolean>(`
    !!document.querySelector(${JSON.stringify(`table[aria-rowcount="${largeCount + 1}"] ${firstFile}`)})
  `)) || null, abort);
  await page.eval(`(() => {
    document.querySelector(${JSON.stringify(firstFile)}).focus();
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    viewport.scrollTop = viewport.scrollHeight;
  })()`);
  await until('visible final row 650001 with first row pinned', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const row = viewport.querySelector(${JSON.stringify(lastRow)});
    return row && document.activeElement?.matches(${JSON.stringify(firstFile)}) &&
      row.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().top + viewport.clientHeight &&
      row.getBoundingClientRect().top >= viewport.querySelector('thead th').getBoundingClientRect().bottom &&
      viewport.querySelector('tbody').getBoundingClientRect().height <= ${MAX_VIRTUAL_HEIGHT_PX};
  })()`)) || null, abort);
  await key('Tab');
  await until('Tab crosses the spacer after the pinned first row', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const row = document.activeElement?.closest('tr[aria-rowindex="3"]');
    return row && viewport.scrollTop === row.getBoundingClientRect().height;
  })()`)) || null, abort);

  const midScroll = 4_000_000;
  await page.eval(`document.querySelector(${JSON.stringify(fileList)}).scrollTop = ${midScroll}`);
  const midRowIndex = await until('mid-list compressed row before overscan boundary', async () => page.eval<number | null>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const view = viewport.getBoundingClientRect();
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    const bottom = view.top + viewport.clientHeight;
    const rows = [...viewport.querySelectorAll('tbody tr[aria-rowindex]')];
    const lastVisible = rows.findLast((row) => {
      const box = row.getBoundingClientRect();
      return box.top >= top && box.bottom <= bottom;
    });
    const next = lastVisible?.nextElementSibling;
    if (!lastVisible || !next?.matches('tr[aria-rowindex]') || next.getBoundingClientRect().bottom <= bottom) return null;
    lastVisible.querySelector('button.file-name').focus();
    return Number(lastVisible.getAttribute('aria-rowindex'));
  })()`), abort);
  await key('Tab');
  await until('compressed Tab keeps next overscan row inside viewport', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const active = document.activeElement;
    const row = active?.closest('tr[aria-rowindex="${midRowIndex + 1}"]');
    if (!row || !active) return false;
    const view = viewport.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    return box.top >= top && box.bottom <= view.top + viewport.clientHeight &&
      box.left >= view.left && box.right <= view.left + viewport.clientWidth;
  })()`)) || null, abort);

  // Native Tab steps: trace focus, scroll and key events, and report them when a probe times out.
  const traceFocus = () => page.eval(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const describe = (el) => [el?.tagName, el?.getAttribute?.('aria-label'), el?.closest?.('tr')?.getAttribute('aria-rowindex'), el?.tabIndex].join('|');
    const trace = window.__focusTrace = [];
    window.__stopFocusTrace?.();
    const record = (event) => trace.push([event.type, Math.round(performance.now()), viewport.scrollTop,
      describe(event.target), event.key ?? '', describe(document.activeElement)].join(' '));
    const events = ['keydown', 'keyup', 'focusin', 'focusout', 'scroll'];
    for (const type of events) document.addEventListener(type, record, true);
    window.__stopFocusTrace = () => events.forEach((type) => document.removeEventListener(type, record, true));
  })()`);
  const withFocusSnapshot = async <T,>(step: Promise<T>): Promise<T> => step.catch(async (error: unknown) => {
    const snapshot = await page.eval<string>(`(() => {
      const viewport = document.querySelector(${JSON.stringify(fileList)});
      const active = document.activeElement;
      const rect = (el) => el && (({ top, bottom, left, right }) => ({ top, bottom, left, right }))(el.getBoundingClientRect());
      return JSON.stringify({ trace: window.__focusTrace, scrollTop: viewport.scrollTop, view: rect(viewport), clientHeight: viewport.clientHeight,
        headerBottom: viewport.querySelector('thead th').getBoundingClientRect().bottom,
        active: { tag: active?.tagName, label: active?.getAttribute('aria-label') ?? active?.textContent?.slice(0, 40),
          row: active?.closest('tr')?.getAttribute('aria-rowindex'), tabIndex: active?.tabIndex, rect: rect(active) },
        tabbableRows: [...viewport.querySelectorAll('tbody tr')].filter((row) => row.querySelector('button[tabindex="0"]'))
          .map((row) => row.getAttribute('aria-rowindex')) });
    })()`).catch((snapshotError: unknown) => `unavailable: ${String(snapshotError)}`);
    throw new Error(`${error instanceof Error ? error.message : String(error)}; focus snapshot ${snapshot}`);
  });

  await page.eval(`document.querySelector(${JSON.stringify(fileList)}).scrollTop = ${midScroll}`);
  await until('header focused with tabbable rows rendered for the new offset', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const header = [...viewport.querySelectorAll('thead button')].at(-1);
    header.focus({ preventScroll: true });
    const box = viewport.querySelector('tbody button[tabindex="0"]:enabled')?.getBoundingClientRect();
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    const bottom = viewport.getBoundingClientRect().top + viewport.clientHeight;
    return document.activeElement === header && viewport.scrollTop === ${midScroll} &&
      !!box && box.top >= top && box.bottom <= bottom;
  })()`)) || null, abort);
  await traceFocus();
  await key('Tab');
  await withFocusSnapshot(until('Tab from the sticky header lands on a visible row', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const active = document.activeElement;
    if (!active?.closest('tbody tr[aria-rowindex]')) return false;
    const view = viewport.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    return box.top >= top && box.bottom <= view.top + viewport.clientHeight;
  })()`)) || null, abort));

  // Spacer rounding at this offset leaves the row above the first tabbable row exactly on the boundary.
  const boundaryScroll = 4_000_099;
  await page.eval(`document.querySelector(${JSON.stringify(fileList)}).scrollTop = ${boundaryScroll}`);
  const firstTabbable = await until('first tabbable row at the rounding boundary', async () => page.eval<number | null>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const button = viewport.querySelector('tbody button[tabindex="0"]:enabled');
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    if (!button || button.getBoundingClientRect().top < top) return null;
    button.focus();
    return document.activeElement === button ? Number(button.closest('tr').getAttribute('aria-rowindex')) : null;
  })()`), abort);
  await traceFocus();
  await key('Tab', CDP_SHIFT_MODIFIER);
  await withFocusSnapshot(until('Shift+Tab from the first tabbable row reaches the row above, visible', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const active = document.activeElement;
    if (!active?.closest('tr[aria-rowindex="${firstTabbable - 1}"]')) return false;
    const view = viewport.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    return box.top >= top && box.bottom <= view.top + viewport.clientHeight;
  })()`)) || null, abort));

  await page.eval(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    viewport.style.width = '360px';
    viewport.scrollTop = 0;
  })()`);
  await until('narrow viewport with horizontal overflow at top', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const button = viewport.querySelector(${JSON.stringify(firstFile)});
    if (!button || viewport.scrollWidth <= viewport.clientWidth) return false;
    button.focus();
    viewport.scrollLeft = viewport.scrollWidth;
    viewport.scrollTop = viewport.scrollHeight;
    return viewport.scrollLeft > 0;
  })()`)) || null, abort);
  await until('pinned first row with horizontal scroll at bottom', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    return !!viewport.querySelector(${JSON.stringify(lastRow)}) &&
      document.activeElement?.matches(${JSON.stringify(firstFile)}) && viewport.scrollLeft > 0;
  })()`)) || null, abort);
  await key('Tab');
  await until('Tab across spacer reveals focused control horizontally and vertically', async () => (await page.eval<boolean>(`(() => {
    const viewport = document.querySelector(${JSON.stringify(fileList)});
    const active = document.activeElement;
    const row = active?.closest('tr[aria-rowindex="3"]');
    if (!row || !active) return false;
    const view = viewport.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    const top = viewport.querySelector('thead th').getBoundingClientRect().bottom;
    return box.top >= top && box.bottom <= view.top + viewport.clientHeight &&
      box.left >= view.left && box.right <= view.left + viewport.clientWidth;
  })()`)) || null, abort);
  await page.eval(`document.querySelector(${JSON.stringify(fileList)}).style.width = ''`);
  await click('Grid view');
  const lastPage = await page.eval<string>("document.querySelector('.grid-jump input').max");
  await input('.grid-jump input', lastPage);
  await click('Go', '.grid-jump');
  await contains(`file-${largeCount}.txt`, '.file-grid');
  console.log('smoke: 650,000 files reached visible aria-rowindex="650001" with compressed Tab and horizontal reveal');
}
