import { deepStrictEqual } from 'node:assert';
import { until } from '@cujuju/electron-demo-screenshots';
import type { launchDemo } from './launch.mts';
import { DEMO_UNBOUND_MOUNT } from './fixtures.mts';
import { openPage, PAGES } from './pages.mts';
import { CDP_SHIFT_MODIFIER, type SmokeDriver } from './smokeDriver.mts';

const flyout = ':popover-open .cujuju-select-flyout-panel';
const optionsMenu = '[popover]:popover-open [role="dialog"][aria-label="Mount options"]';
type DemoDaemon = Awaited<ReturnType<typeof launchDemo>>['daemon'];

const optionsMenuOpen = (page: SmokeDriver['page'], open: boolean) => page.eval<boolean>(`!!document.querySelector('${optionsMenu}') === ${open}`);

async function openOptions({ page, abort, click }: Pick<SmokeDriver, 'page' | 'abort' | 'click'>, scope: string) {
  await click('Mount options', scope);
  // onShown focuses the first item after paint; wait so later focus moves aren't overwritten.
  await until('mount options focused', async () => (await page.eval<boolean>(
    `!!document.querySelector('${optionsMenu}')?.contains(document.activeElement)`,
  )) || null, abort);
}

// Real pointer input, so the document-level outside-click listener sees it.
async function pressOutside({ page }: Pick<SmokeDriver, 'page'>) {
  const { x, y } = await page.eval<{ x: number; y: number }>(`(() => {
    const box = document.querySelector('.page-header h1').getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

export async function verifyDashboard({ page, abort, click, contains, escape }: SmokeDriver) {
  await openPage(page, 'Dashboard', abort);
  const defaultWindow = { width: 1120, height: 760 };
  await page.send('Emulation.setDeviceMetricsOverride', { ...defaultWindow, mobile: false, deviceScaleFactor: 1 });
  try {
    const fits = await page.eval<boolean>(`(() => {
      const bar = document.querySelector('.titlebar');
      return bar.offsetHeight === 32 && bar.querySelector('.build-card')?.textContent.trim() === 'rclone running'
        && [...document.querySelectorAll('main, .drive-map, .drive-bay .inspector, .dashboard-split .panel')]
          .every((panel) => panel.scrollHeight <= panel.clientHeight && panel.scrollWidth <= panel.clientWidth);
    })()`);
    if (!fits) throw new Error('The populated dashboard must fit the default window under the compact daemon controls.');
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
  const sidebarExpanded = (value: boolean) => until('sidebar toggle', async () => (await page.eval<boolean>(
    `document.querySelector('.sidebar-toggle').getAttribute('aria-expanded') === "${value}"`,
  )) || null, abort);
  await page.eval("document.querySelector('.sidebar-toggle').click()");
  await sidebarExpanded(true);
  await page.eval(`document.querySelector('.nav-btn[aria-label="Dashboard"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await sidebarExpanded(false);
  await page.eval("document.querySelector('.build-card').click()");
  await contains('Check automatically');
  await openPage(page, 'Dashboard', abort);
  await click('Archive Bucket', '.drive-map');
  await contains('Archive Bucket', '.drive-bay .inspector');
  await click('New mount');
  await contains('VFS cache mode', 'dialog[open]');
  // The mount form overflows the demo window; its actions must stay inside the drawer.
  if (!await page.eval<boolean>(`(() => {
    const drawer = document.querySelector('dialog[open]').getBoundingClientRect();
    const actions = document.querySelector('dialog[open] form > .form-actions').getBoundingClientRect();
    return actions.top >= drawer.top && actions.bottom <= drawer.bottom;
  })()`)) throw new Error('New mount drawer actions are outside the drawer.');
  const selectPlaceholderVisible = await page.eval<boolean>(`(() => {
    const placeholder = document.querySelector('dialog[open] .cujuju-select-flyout-placeholder');
    if (!placeholder) return false;
    const style = getComputedStyle(placeholder);
    return style.fontStyle === 'italic' && style.opacity === '1';
  })()`);
  if (!selectPlaceholderVisible) throw new Error('Select placeholder did not use readable placeholder styling.');
  await click('Cache max size', 'dialog[open]');
  await contains('10 GiB', flyout);
  await escape();
  await until('Escape closes only the flyout', async () => (await page.eval<boolean>(
    `!document.querySelector('${flyout}') && !!document.querySelector('dialog[open]')`,
  )) || null, abort);
  await escape();
  await until('mount drawer dismissal', async () => (await page.eval<boolean>('!document.querySelector("dialog[open]")')) || null, abort);
  await click('Check quota');
  await contains('42 GiB used');
}

export async function verifyMounts({ page, abort, click, contains, input, key }: SmokeDriver) {
  await openPage(page, 'Storage', abort);
  await click('gdrive-vault', '.remote-well');
  await contains('Personal Vault', '.storage-details');
  const unbound = `[data-mount="${DEMO_UNBOUND_MOUNT}"]`;
  await contains('Not bound to a configuration', unbound);
  await page.eval(`[...document.querySelectorAll('${unbound} button')]
    .find((button) => button.textContent.trim() === 'Bind to this configuration').focus()`);
  await key('Enter');
  await contains('Media Library', unbound);
  await until('bound mount retains row focus', async () => (await page.eval<boolean>(
    `document.activeElement?.matches('${unbound}')`,
  )) || null, abort);
  if (!await page.eval(`window.api.initialize().then(({ settings, snapshot }) => snapshot.daemon.configId &&
    settings.mounts.find(({ id }) => id === ${JSON.stringify(DEMO_UNBOUND_MOUNT)})?.configId === snapshot.daemon.configId)`)) {
    throw new Error('Binding did not save the verified daemon configuration.');
  }
  const inspector = '.storage-details';
  await openOptions({ page, abort, click }, inspector);
  if (await page.eval(`[...document.querySelectorAll('${optionsMenu} button')].some((button) => button.textContent === 'Open folder')`)) {
    throw new Error('Attached mount exposed the local Open folder action.');
  }
  await pressOutside({ page });
  await until('outside click closes mount options', async () => (await optionsMenuOpen(page, false)) || null, abort);
  await click('Archive Bucket', '.remote-well');
  await contains('Archive Bucket', inspector);
  await openOptions({ page, abort, click }, inspector);
  await click('Edit mount profile', optionsMenu);
  const titleBarClear = await page.eval<boolean>(`(() => {
    const title = document.querySelector('.titlebar');
    const bar = title.getBoundingClientRect();
    const drawer = document.querySelector('dialog[aria-label="Edit mount profile"]').getBoundingClientRect();
    const hit = document.elementFromPoint(bar.right - 1, bar.bottom - 1);
    return title.contains(hit) && drawer.top >= bar.bottom && document.querySelector('.shell-body').inert && title.querySelector('.daemon-controls').inert;
  })()`);
  if (!titleBarClear) throw new Error('Mount editor must leave the title bar accessible and the workspace inert.');
  if (await page.eval(`!!document.querySelector('dialog [aria-label="Choose folder"]')`)) {
    throw new Error('Attached mount profile exposed the local folder picker.');
  }
  await input('dialog input', 'Unsaved archive');
  await click('Close drawer', 'dialog[open]');
  await openOptions({ page, abort, click }, inspector);
  await contains('Archive Bucket', optionsMenu);
  await click('Edit mount profile', optionsMenu);
  const customSize = await page.eval<string>(`document.querySelector('dialog [aria-label="Custom cache max size"]')?.value`);
  if (customSize !== '4G') throw new Error('Custom cache max size did not initialize.');
  await click('Cache max size', 'dialog[open]');
  await contains('10 GiB', flyout);
  await click('10 GiB', flyout);
  await contains('10 GiB', 'dialog [aria-label="Cache max size"]');
  await click('Advanced options', 'dialog[open]');
  await contains('--direct-io', flyout);
  await click('Mount · --direct-io — Bypass kernel data caching', flyout);
  await click('Advanced options', 'dialog[open]');
  await contains('--dir-cache-time', flyout);
  await click('VFS · --dir-cache-time — Time to cache directory entries', flyout);
  const editedOptions = await page.eval<boolean>(`(() => {
    const drawer = document.querySelector('dialog[open]');
    const picker = drawer.querySelector('[aria-label="Advanced options"]');
    if (!picker.textContent.includes('Add a mount or VFS option…') || !drawer.querySelector('[aria-label="--direct-io"]')?.checked) return false;
    drawer.querySelector('[aria-label="Remove --direct-io"]').click();
    return !drawer.querySelector('[aria-label="--direct-io"]') && drawer.querySelector('[aria-label="--dir-cache-time"]')?.value === '5m';
  })()`);
  if (!editedOptions) throw new Error('Mount pickers did not initialize or update as expected.');
  await input('dialog [aria-label="--dir-cache-time"]', '10m');
  await click('Save profile', 'dialog[open]');
  await until('mount options saved', async () => (await page.eval<boolean>(`window.api.initialize().then(({settings}) =>
    settings.mounts.some((mount) => mount.id === 'archive-bucket' && mount.vfsCacheMaxSize === '10G' &&
      mount.vfsOpts?.DirCacheTime === '10m' && !mount.mountOpts))`)) || null, abort);
  await click('Mount', inspector);
  await contains('Unmount', inspector);
  await openOptions({ page, abort, click }, inspector);
  await click('Refresh VFS cache', optionsMenu);
  await contains('VFS cache refreshed.');
  await click('Unmount', inspector);
  await contains('Drive unmounted.');
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

async function verifyRemoteFolderDrawers({ page, abort, click, contains, escape, input }: SmokeDriver, vault: string) {
  const drawer = 'dialog.drawer[open]';
  const picker = '.folder-picker-dialog:modal';
  const drive = '[data-remote="gdrive"]';
  const smb = '[data-remote="smoke-smb"]';
  const mountBrowse = 'Browse remote subfolder';
  const storageBrowse = 'Browse storage subfolder';
  const subfolder = (browse: string) => `${drawer} input:has(+ button[aria-label="${browse}"])`;
  const storageRemote = `document.querySelector('${drawer} [role="combobox"][aria-label="Storage remote"]')?.textContent.trim()`;
  const waitFor = (label: string, expression: string) => until(label, async () => (await page.eval<boolean>(expression)) || null, abort);
  const pickerButton = (label: string) => `[...document.querySelectorAll('${picker} button')]
    .find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
  const selectFolder = 'Select this folder';
  const newFolder = 'New folder';
  const openFolder = async (name: string) => {
    const button = `[...document.querySelectorAll('${picker} .folder-picker-item:enabled')]
      .find((item) => item.querySelector('.folder-picker-name')?.textContent === ${JSON.stringify(name)})`;
    await waitFor(`${name} folder in picker`, `!!(${button})`);
    await page.eval(`(${button}).click()`);
  };
  const expectSubfolder = (browse: string, value: string) => waitFor(`${value} in drawer subfolder field`,
    `document.querySelector('${subfolder(browse)}')?.value === ${JSON.stringify(value)}`);

  await click('gdrive', drive);
  await click('Add mount', '.storage-details');
  await contains('Mount point', drawer);
  const mountTrigger = `${drawer} button[aria-label="${mountBrowse}"]`;
  await page.eval(`document.querySelector('${mountTrigger}').focus()`);
  await click(mountBrowse, drawer);
  await waitFor('modal folder picker search focus', `document.activeElement?.matches('${picker} input[type=search]')`);
  await escape();
  await waitFor('Escape closes the picker and restores focus in the open mount drawer',
    `!document.querySelector('.folder-picker-dialog') && document.activeElement?.matches('${mountTrigger}')`);
  await click(mountBrowse, drawer);
  await openFolder('Photos');
  await click(selectFolder, picker);
  await expectSubfolder(mountBrowse, 'Photos');
  await click('Close drawer', drawer);

  await click('Create vault', '.storage-details');
  await contains('Vault password', drawer);
  await click('Generate password', drawer);
  await waitFor('generated password', 'document.querySelector("dialog input[type=password]")?.value.length === 64');
  await click(storageBrowse, drawer);
  await openFolder('Documents');
  await contains('This folder already contains 1 item', `${picker} .folder-picker-notice [role=status]`);
  await waitFor('non-empty vault folder can be selected', `(${pickerButton(selectFolder)})?.disabled === false`);
  await click('gdrive:', picker);
  await waitFor('new folder enabled at Drive root', `(${pickerButton(newFolder)})?.disabled === false`);
  await click(newFolder, picker);
  await input(`${picker} input[aria-label="New folder name"]`, 'VaultBox');
  await click('Create', picker);
  await contains('VaultBox', `${picker} [aria-current=location]`);
  await contains('Empty folder. Ready for an encrypted vault.', `${picker} .folder-picker-list`);
  await click(selectFolder, picker);
  await expectSubfolder(storageBrowse, 'VaultBox');
  const invalidPath = '\\Personal-Drive';
  await input(subfolder(storageBrowse), invalidPath);
  await contains('Use forward slashes', `${drawer} .field [role=alert]`);
  await click('Close drawer', drawer);

  if (!await page.eval<boolean>(`window.api.createRemote({ name: 'smoke-smb', type: 'smb', parameters: {} })
    .then(({ state }) => state === 'complete')`)) throw new Error('Could not create the smoke SMB remote.');
  try {
    await page.eval(`(async () => {
      const { sessionId, configId } = (await window.api.initialize()).snapshot.daemon;
      await window.api.mkdir({ sessionId, configId }, { remote: 'smoke-smb', path: '' }, 'Personal-Drive');
    })()`);
    await contains('smoke-smb', smb);
    await click('smoke-smb', smb);
    await click('Create vault', '.storage-details');
    await waitFor('SMB preselected as vault storage', `${storageRemote} === 'smoke-smb'`);
    await contains('This remote requires a bucket or share subfolder.', `${drawer} .field-hint`);
    await click(storageBrowse, drawer);
    await contains('Choose a bucket or share below before selecting a folder.', `${picker} .folder-picker-notice [role=status]`);
    const pickerButtonsDisabled = (disabled: boolean) => `(${pickerButton(selectFolder)})?.disabled === ${disabled} &&
      (${pickerButton(newFolder)})?.disabled === ${disabled}`;
    await waitFor('SMB root blocks selection and folder creation', pickerButtonsDisabled(true));
    await openFolder('Personal-Drive');
    await waitFor('SMB share allows selection and folder creation', pickerButtonsDisabled(false));
    await click(selectFolder, picker);
    await expectSubfolder(storageBrowse, 'Personal-Drive');
    await click('Close drawer', drawer);
    const cryptError = (targetPath: string) => page.eval<string>(`(async () => {
      return window.api.createCryptRemote({ name: 'smoke-smb-vault', targetRemote: 'smoke-smb',
        targetPath: ${JSON.stringify(targetPath)}, password: await window.api.generateSecret(),
        filenameEncryption: 'standard', directoryNameEncryption: true }).then(() => '', (error) => error.message);
    })()`);
    const rootError = await cryptError('');
    if (!rootError.includes('bucket or share')) throw new Error(`Unexpected SMB vault root result: ${rootError || 'accepted'}`);
    const syntaxError = await cryptError(invalidPath);
    if (!syntaxError.includes('Invalid remote path')) throw new Error(`Unexpected SMB vault path result: ${syntaxError || 'accepted'}`);
  } finally {
    await page.eval("window.api.deleteRemote('smoke-smb')");
  }
  await waitFor('temporary SMB remote removed', `!document.querySelector('${smb}')`);

  await click('gdrive-vault', vault);
  await click('Vault options', '.storage-details');
  await click('Edit vault', '.options-menu');
  await waitFor('Drive selected as existing vault storage', `${storageRemote} === 'gdrive'`);
  await expectSubfolder(storageBrowse, 'vault');
  await click(storageBrowse, drawer);
  await click('gdrive:', picker);
  await openFolder('Documents');
  await waitFor('Documents selectable for existing vault', `(${pickerButton(selectFolder)})?.disabled === false`);
  await click(selectFolder, picker);
  await expectSubfolder(storageBrowse, 'Documents');
  await click('Close drawer', drawer);
}

export async function verifyRemotes(driver: SmokeDriver) {
  const { page, abort, click, contains, escape, input, key } = driver;
  await openPage(page, 'Storage', abort);
  const vault = '[data-remote="gdrive"]';
  await click('gdrive-vault', vault);
  if (!await page.eval(`(() => {
    const card = document.querySelector('${vault}');
    const route = card.querySelector('[data-mount="personal-vault"]');
    return !card.querySelector('.remote-well') && card.querySelectorAll('.remote-heading').length === 1 &&
      ['Personal Vault', 'Encrypted', 'gdrive:vault'].every(text => route?.textContent.includes(text)) &&
      document.querySelector('.storage-details .properties').textContent.includes('standard');
  })()`)) throw new Error('The provider must show one encrypted drive route with its details in the inspector.');
  await click('Mounted', '[aria-label="Filter storage"]');
  if (!await page.eval(`!!document.querySelector('${vault} [data-mount="personal-vault"]') &&
    !!document.querySelector('.storage-details [title^="Browse gdrive-vault:"]') &&
    !document.querySelector('[data-mount="archive-bucket"]')`)) throw new Error('Mounted filter or route controls are misplaced.');
  await click('All storage', '[aria-label="Filter storage"]');
  const profile = '.storage-details';
  await openOptions({ page, abort, click }, profile);
  await click('Edit mount profile', optionsMenu);
  if (!await page.eval(`document.querySelector('dialog[open] input')?.value === 'Personal Vault'`)) throw new Error('Wrong mount profile opened.');
  await click('Close drawer', 'dialog[open]');
  const trigger = `${profile} [aria-label="Mount options"]`;
  await openOptions({ page, abort, click }, profile);
  // Keyboard-arming Delete replaces the focused button, dropping focus to <body>.
  await page.eval(`[...document.querySelectorAll('${optionsMenu} button')].find((button) => button.textContent.trim() === 'Delete profile').focus()`);
  await key('Enter');
  await contains('The drive will stay mounted.', optionsMenu);
  await escape();
  await until('Escape closes mount options and restores focus', async () => (await page.eval<boolean>(
    `!document.querySelector('${optionsMenu}') && document.activeElement?.matches('${trigger}')`,
  )) || null, abort);
  await openOptions({ page, abort, click }, profile);
  if (await page.eval<boolean>(`document.querySelector('${optionsMenu}').textContent.includes('stay mounted')`)) {
    throw new Error('Reopened mount options kept the armed delete confirmation.');
  }
  await key('Tab', CDP_SHIFT_MODIFIER);
  await until('Shift+Tab out closes mount options', async () => (await optionsMenuOpen(page, false)) || null, abort);
  await openOptions({ page, abort, click }, profile);
  await page.eval(`[...document.querySelectorAll('${optionsMenu} button')].at(-1).focus()`);
  await key('Tab');
  await until('Tab past the last item closes mount options', async () => (await optionsMenuOpen(page, false)) || null, abort);
  await click('Test connection');
  await contains('Connection passed.');
  await verifyRemoteFolderDrawers(driver, vault);
  await click('Vault options', '.storage-details');
  await click('Use as template', '.options-menu');
  await contains('gdrive-vault (encrypted)', 'dialog[open]');
  if (!await page.eval<boolean>(`document.querySelector('dialog input.path')?.value === 'vault' &&
    [...document.querySelectorAll('dialog input[type=password]')].every((field) => field.value === '')`)) {
    throw new Error('Template settings did not initialize correctly.');
  }
  await input('dialog input[name=vaultName]', 'smoke-vault-copy');
  await input('dialog input.path', 'copied-folder');
  await click('Create vault', 'dialog[open]');
  await contains('smoke-vault-copy');
  await click('Add remote');
  await until('provider picker', async () => (await page.eval<boolean>(`!!document.querySelector('dialog [aria-label="Popular providers"]')`)) || null, abort);
  const catalogTrigger = `Array.from(document.querySelectorAll('dialog.drawer button')).find((button) => button.textContent.trim() === 'More…')`;
  await page.eval(`${catalogTrigger}.focus()`);
  await click('More…', 'dialog[open]');
  await until('provider catalog dialog', async () => (await page.eval<boolean>(`(() => {
    const catalog = document.querySelector('.modal-dialog:modal');
    if (document.activeElement !== catalog?.querySelector('input[type=search]')) return false;
    const items = [...catalog.querySelectorAll('[role=group] .provider-catalog-item strong')].map((el) => el.textContent.trim());
    return items.length >= 13 && items.every((label, i) => i === 0 || items[i - 1].localeCompare(label, undefined, { sensitivity: 'base' }) <= 0);
  })()`)) || null, abort);
  for (let tab = 0; tab < 2; tab += 1) {
    await key('Tab', CDP_SHIFT_MODIFIER);
    if (await page.eval<boolean>(`document.activeElement?.closest('dialog') !== document.querySelector('.modal-dialog')`)) {
      throw new Error('Reverse Tab moved focus outside the provider catalog.');
    }
  }
  await escape();
  await until('Escape closes only provider catalog', async () => (await page.eval<boolean>(
    `!document.querySelector('.modal-dialog') && document.activeElement === ${catalogTrigger}`,
  )) || null, abort);
  const selectCatalogProvider = (name: string) => page.eval(`[...document.querySelectorAll('.modal-dialog .provider-catalog-item')]
    .find((button) => button.querySelector('strong')?.textContent === ${JSON.stringify(name)}).click()`);
  await click('More…', 'dialog[open]');
  await selectCatalogProvider('Memory');
  await page.eval(`[...document.querySelectorAll('dialog.drawer .provider-picker button')]
    .find((button) => button.textContent.trim() === 'Memory').focus()`);
  await click('Memory', 'dialog[open]');
  await selectCatalogProvider('SFTP');
  await until('provider selection restores focus when its trigger disappears', async () => (await page.eval<boolean>(
    `!document.querySelector('.modal-dialog') && document.activeElement === ${catalogTrigger}`,
  )) || null, abort);
  await contains('Advanced options', 'dialog[open]');
  await until('SFTP endpoint row', async () => (await page.eval<boolean>(
    `document.querySelectorAll('dialog .endpoint-row input').length === 3 && document.querySelector('dialog .endpoint-row')?.textContent.includes('@') && document.querySelector('dialog .endpoint-row')?.textContent.includes(':')`,
  )) || null, abort);
  await until('masked SFTP credential', async () => (await page.eval<boolean>('!!document.querySelector("dialog input[type=password]")')) || null, abort);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 520, deviceScaleFactor: 1, mobile: false });
  const drawerScrolls = await page.eval<boolean>(`(() => {
    const dialog = document.querySelector('dialog[open]');
    const inner = dialog?.querySelector('.drawer-inner');
    const submit = dialog?.querySelector('button[type=submit]');
    const advanced = dialog?.querySelector('details.advanced');
    if (advanced) advanced.open = true;
    if (!dialog || !inner || !submit) return false;
    const fits = dialog.getBoundingClientRect().bottom <= window.innerHeight;
    if (inner.scrollHeight <= inner.clientHeight) return false;
    inner.scrollTop = inner.scrollHeight;
    const innerRect = inner.getBoundingClientRect();
    const submitRect = submit.getBoundingClientRect();
    return fits && inner.scrollTop > 0 && submitRect.top >= innerRect.top && submitRect.bottom <= innerRect.bottom;
  })()`);
  await page.send('Emulation.clearDeviceMetricsOverride');
  if (!drawerScrolls) throw new Error('Drawer overflowed the viewport or failed to scroll.');
  await click('Close drawer', 'dialog[open]');
  const editRemote = async (name: string) => {
    await click(name, '.remote-well');
    await click('Edit', '.storage-details');
  };
  await editRemote('nas-sftp');
  await until('SFTP edit projects configured port and boolean while keeping its host write-only', async () => (await page.eval<boolean>(`(() => {
    const drawer = document.querySelector('dialog[aria-label="Edit remote"]');
    return drawer?.querySelector('.endpoint-row input.numeric')?.value === '2222'
      && drawer.querySelector('.endpoint-row input.path')?.value === ''
      && [...drawer.querySelectorAll('label')].find((label) => label.textContent === 'key_use_agent')?.querySelector('input')?.checked;
  })()`)) || null, abort);
  await click('Close drawer', 'dialog[open]');

  await editRemote('gdrive');
  await contains('Reconnect account', 'dialog[open]');
  await click('Save remote', 'dialog[open]');
  await contains('Use rclone’s shared client?', 'dialog[open]');
  await click('Close', 'dialog[open]');
  await editRemote('gdrive');
  await contains('Use rclone’s shared client?', 'dialog[open]');
  await click('Use shared client', 'dialog[open]');
  await contains('Keep sign-in', 'dialog[open]');
  await click('Keep sign-in', 'dialog[open]');
  await contains('Continue without shared drive', 'dialog[open]');
  await click('Continue without shared drive', 'dialog[open]');
  await until('completed remote configuration closes the editor', async () =>
    (await page.eval<boolean>(`!document.querySelector('dialog[open]')`)) || null, abort);
}

export async function verifyTransfers({ page, abort, click, contains, input, escape }: SmokeDriver, daemon: DemoDaemon) {
  await openPage(page, 'Transfers', abort);
  await contains('Photos/reports.zip');
  await click('Photos/reports.zip');
  await contains('reports.zip', 'table');
  await openPage(page, 'Transfers', abort);
  await contains('gdrive-vault:Archive', '.transfer-route');
  await click('gdrive-vault:Archive', '.transfer-route');
  await contains('Archive');
  await openPage(page, 'Transfers', abort);
  daemon.replaceTransferHistory('replacement-history.zip');
  await page.eval('window.api.stopDaemon().then(() => window.api.startDaemon())');
  await contains('rclone core/transferred returned an invalid response.');
  await contains('Retry');
  if (await page.eval("document.querySelector('main')?.textContent?.includes('Photos/reports.zip')")) {
    throw new Error('Transfer history from the previous connection is still visible.');
  }
  await click('Retry');
  await contains('replacement-history.zip');
  await click('Custom');
  await contains('Custom bandwidth limit', '.bandwidth-editor:popover-open');
  await escape();
  await click('Custom');
  await input('.bandwidth-editor input', '10M');
  await click('Apply limit', '.bandwidth-editor:popover-open');
  await until('custom limit applied', async () => (await page.eval<boolean>(`!document.querySelector('.bandwidth-editor:popover-open') &&
    document.querySelector('.bandwidth-controls .chip')?.textContent.includes('10')`)) || null, abort);
  await click('5M');
  await until('5M bandwidth preset selected', async () => (await page.eval<boolean>(`
    [...document.querySelectorAll('[aria-label="Bandwidth presets"] button')].some(
      (button) => button.textContent.trim() === '5M' && button.getAttribute('aria-pressed') === 'true')
  `)) || null, abort);
  await click('25M');
  await until('bandwidth cap', async () => (await page.eval<boolean>(`document.querySelector('.bandwidth-controls button[aria-pressed=true]')?.textContent === '25M'`)) || null, abort);
  await click('Options for Photos to Encrypted Vault');
  await contains('Delete job', '.options-menu');
  await escape();
  await click('Recent job runs');
  await contains('No job runs yet.');
  await click('Completed transfers');
  await contains('replacement-history.zip');
  await click('Run dry run');
  await contains('Finished (dry run)');
  await click('New job');
  await contains('Use remote:folder or an absolute path.', 'dialog[open]');
  const excludeHint = await page.eval<string>(`(() => {
    const input = document.querySelector('dialog[open] textarea');
    return document.getElementById(input.getAttribute('aria-describedby'))?.textContent;
  })()`);
  if (excludeHint !== 'One rclone pattern per line.') throw new Error('Job exclusions need a persistent accessible description.');
  await until('source folder picker', async () => (await page.eval<boolean>(`!!document.querySelector('dialog[open] button[aria-label="Choose source folder"]')`)) || null, abort);
  await click('Close drawer', 'dialog[open]');
}

export async function verifyLogs({ page, abort, click, contains }: SmokeDriver) {
  await openPage(page, 'Logs', abort);
  await page.eval(`document.querySelector('.log-marker').focus(); window.api.stopDaemon().then(() => window.api.startDaemon())`);
  if (!await page.eval("document.activeElement.matches('.log-marker')")) throw new Error('Live event lost marker focus.');
  await click('Pause');
  await click('Jump to info event', '.log-timeline');
  await contains('Info', '.log-line.selected');
  await contains('Resume');
  await click('Clear view');
  await contains('No log entries in this view.');
}

export async function verifySettings({ page, abort, click, contains, key }: SmokeDriver) {
  await openPage(page, 'Settings', abort);
  await click('General');
  await contains('Start minimized');
  if (await page.eval("document.querySelector('main')?.textContent?.includes('Launch at login')")) {
    throw new Error('Launch at login is unavailable in the demo profile.');
  }
  await click('Appearance');
  await contains('Follow system appearance', '.theme-grid');
  const previews = () => page.eval<string[]>(`[...document.querySelectorAll('.theme-preview')].map((card) =>
    getComputedStyle(card).backgroundColor + getComputedStyle(card.querySelector('.transfer-pill')).backgroundColor)`);
  const before = await previews();
  if (new Set(before).size < 2) throw new Error('Theme cards did not render distinct palettes.');
  await page.eval(`(() => {
    const light = document.querySelector('input[name="theme"][value="light"]');
    light.focus();
    light.click();
  })()`);
  await contains('Light theme', '.preferences-hero');
  deepStrictEqual(await previews(), before, 'Active theme changed the card previews.');
  await key('ArrowLeft');
  await contains('Solarized Dark', '.preferences-hero');
  if (!await page.eval("document.activeElement.matches('input[name=theme]:checked:focus-visible')")) {
    throw new Error('Theme selection lost keyboard focus.');
  }
  const sidebarIcons = (style: string, relayGlyphs: number) => until(`${style} sidebar icons`, async () => (await page.eval<boolean>(`
    !!document.querySelector('.sidebar[data-icons="${style}"]') && document.querySelectorAll('.sidebar .relay-glyph').length === ${relayGlyphs}
  `)) || null, abort);
  await sidebarIcons('glass', 0);
  await click('Relay', '[aria-label="Sidebar icons"]');
  await sidebarIcons('relay', PAGES.length);
  await click('Frosted glass', '[aria-label="Sidebar icons"]');
  await sidebarIcons('glass', 0);
  await click('Daemon & Security');
  await contains('rclone.conf encryption');
  await contains('Update rclone on the host running the external daemon.');
  await click('Notifications');
  await contains('Daemon error alerts');
  await click('Send test notice');
  await contains('Test notice requested.');
  await click('Updates');
  await contains('Check automatically');
  await click('At a set time');
  await contains('Install at');
  await click('Off');
  await click('About');
  await contains('About LudyRudy');
  await page.eval("document.querySelector('.build-card').click()");
  await contains('Check automatically');
}
