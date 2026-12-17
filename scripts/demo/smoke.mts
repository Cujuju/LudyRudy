import { Cdp, freePort, until } from '@cujuju/electron-demo-screenshots';
import { launchDemo } from './launch.mts';
import { VAULT_MOUNT } from './fixtures.mts';
import { openPage, PAGES } from './pages.mts';
import { verifyBrowser, verifyLargeBrowserListing } from './smokeBrowser.mts';
import { createSmokeDriver } from './smokeDriver.mts';
import { verifyDashboard, verifyLogs, verifyMounts, verifyRemotes, verifySettings, verifyTransfers } from './smokePages.mts';

const EXPECTED_REMOTES = ['gdrive', 'gdrive-vault', 'b2-backups', 's3-media', 'nas-sftp'];
// Grouped controls share --control-height so they line up with buttons and selects in the same row.
const MISSIZED_CONTROLS = `(() => {
  const expected = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-height'));
  return [...document.querySelectorAll('main :is(.segmented, .search-field, .input-group)')]
    .filter((element) => element.getClientRects().length && Math.abs(element.getBoundingClientRect().height - expected) > 0.5)
    .map((element) => element.getAttribute('aria-label') ?? element.className);
})()`;

export async function smoke(): Promise<string[]> {
  const port = await freePort();
  const app = await launchDemo({ debuggingPort: port });
  const errors: string[] = [];
  let cdp: Cdp | undefined;
  try {
    cdp = await Cdp.mainWindow(port, app.exitReason);
    const page = cdp;
    page.on<{ exceptionDetails: { text: string; exception?: { description?: string } } }>('Runtime.exceptionThrown',
      ({ exceptionDetails }) => errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text));
    page.on('Inspector.targetCrashed', () => errors.push('Renderer crashed.'));
    await page.send('Inspector.enable');
    await page.send('Runtime.enable');
    // Chromium suppresses focus events from element.focus() when the window lacks OS focus.
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const abort = () => app.exitReason() ?? (errors.length ? errors.join('\n') : null);
    const matches = async (expression: string) => (await page.eval<boolean>(expression)) || null;
    await until('initial renderer load', () => matches("document.readyState === 'complete'"), abort);

    let reloaded = false;
    await page.send('Page.enable');
    page.on('Page.loadEventFired', () => { reloaded = true; });
    await page.send('Page.reload');
    await until('instrumented renderer reload', () => Promise.resolve(reloaded || null), abort);
    await until('live rclone data', () => matches(`window.api.initialize().then(({snapshot, launchAtLoginSupported}) => {
      const vault = snapshot.remotes.find((remote) => remote.name === 'gdrive-vault');
      return launchAtLoginSupported === false && snapshot.daemon.attached && snapshot.daemon.endpoint === ${JSON.stringify(new URL(app.daemon.endpoint).href)} &&
        snapshot.mounts.some((mount) => mount.mountPoint === ${JSON.stringify(VAULT_MOUNT)} && mount.profileId === 'personal-vault') &&
        snapshot.stats?.bytes === 768 * 1024 ** 2 && vault?.isCrypt && vault.targetRemote === 'gdrive' &&
        vault.targetPath === 'vault' && ${JSON.stringify(EXPECTED_REMOTES)}.every(
          (name) => snapshot.remotes.some((remote) => remote.name === name));
    })`), abort);
    for (const label of PAGES) {
      await openPage(page, label, abort);
      const missized = await page.eval<string[]>(MISSIZED_CONTROLS);
      if (missized.length) throw new Error(`${label} controls differ from --control-height: ${missized.join(', ')}`);
    }
    const ui = createSmokeDriver(page, abort);
    await verifyDashboard(ui);
    await verifyMounts(ui);
    await verifyRemotes(ui);
    await verifyBrowser(ui, app.daemon);
    await verifyLargeBrowserListing(ui, app.daemon);
    await verifyTransfers(ui, app.daemon);
    await verifyLogs(ui);
    await verifySettings(ui);
    const created = await page.eval<boolean>(`window.api.createRemote({ name: 'smoke-files', type: 'memory', parameters: {} })
      .then(({ state }) => state === 'complete')`);
    if (!created) throw new Error('Could not create the smoke file remote.');
    for (const name of ['copy.pdf', 'occupied.pdf']) {
      const response = await fetch(new URL('/operations/copyfile', app.daemon.endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(app.daemon.auth).toString('base64')}` },
        body: JSON.stringify({ srcFs: 'gdrive:', srcRemote: 'schedule.pdf', dstFs: 'smoke-files:', dstRemote: `folder/${name}` }),
      });
      if (!response.ok) throw new Error(`Could not seed ${name} for smoke.`);
    }
    const verified = await page.eval<boolean>(`(async () => {
      const api = window.api;
      const { sessionId, configId } = (await api.initialize()).snapshot.daemon;
      const scope = { sessionId, configId };
      const blockedReveal = await api.revealMount(${JSON.stringify(VAULT_MOUNT)})
        .then(() => false, (error) => error.message.includes('rclone host'));
      if (!blockedReveal) return false;
      const badOverride = await api.updateDaemon({ binaryPath: ${JSON.stringify(import.meta.dirname)} })
        .then(() => false, (error) => error.message.includes('executable rclone binary'));
      if (!badOverride || (await api.initialize()).settings.daemon.binaryPath) return false;
      const vaultFiles = await api.browse({ remote: 'gdrive-vault', path: '' });
      if (vaultFiles.find(({ name }) => name === 'journal.txt')?.encrypted !== 'encrypted-journal') return false;
      const mountPoint = '${process.platform === 'win32' ? 'Z:/' : '/demo/smoke'}';
      const options = { name: 'Smoke', remote: 'smoke-files', remotePath: '', mountPoint, autoMount: false,
        vfsCacheMaxSize: '', vfsCacheMaxAge: '', readOnly: true, extraFlags: [] };
      const root = { remote: 'smoke-files', path: '' };
      const folder = { remote: root.remote, path: 'folder' };
      const has = async (dir, name) => (await api.browse(dir)).some((entry) => entry.name === name);
      if (${process.platform !== 'win32'}) {
        const literal = ${JSON.stringify('literal\\name\r\n')};
        await api.mkdir(scope, root, literal);
        if (!(await has(root, literal))) return false;
        await api.purge(scope, { parent: root, name: literal });
        if (await has(root, literal)) return false;
      }
      if ((await api.createCryptRemote({ name: 'smoke-vault', targetRemote: 'smoke-files', targetPath: 'vault',
        password: await api.generateSecret(), filenameEncryption: 'standard', directoryNameEncryption: true })).state !== 'complete') return false;
      if ((await api.updateRemote({ name: 'smoke-vault', type: 'crypt', parameters: { directory_name_encryption: false } })).state !== 'complete') return false;
      await api.testRemote('smoke-files');
      await api.mkdir(scope, root, 'folder');
      const source = { parent: folder, name: 'copy.pdf' };
      const collidingMove = await api.moveFile(scope, source, 'folder/occupied.pdf')
        .then(() => false, (error) => error.message.includes('destination already exists'));
      if (!collidingMove || !(await has(folder, source.name))) return false;
      await api.moveFile(scope, source, 'folder/moved.pdf');
      if (!(await has(folder, 'moved.pdf')) || (await has(folder, source.name))) return false;
      await api.deleteFile(scope, { parent: folder, name: 'moved.pdf' });
      await api.purge(scope, { parent: root, name: 'folder' });
      if (await has(root, 'folder')) return false;
      const profile = await api.saveMountProfile(scope, options);
      const mounted = await api.mountProfile(scope, profile.id);
      if (!(await api.listVfs()).includes('smoke-files:')) return false;
      await api.vfsStats('smoke-files');
      await api.vfsRefresh(scope, 'smoke-files');
      const refreshFailed = await api.vfsRefresh(scope, 'smoke-files', '', 'missing')
        .then(() => false, (error) => error.message.includes('The path was not found'));
      if (!refreshFailed) return false;
      await api.vfsForget(scope, 'smoke-files');
      const activeMount = (await api.refresh()).mounts.find((entry) => entry.mountPoint === mounted);
      if (!activeMount) return false;
      await api.unmount(scope, activeMount.id);
      await api.deleteMountProfile(profile.id);
      const job = await api.saveJob(scope, { name: 'Smoke', mode: 'copy', source: 'gdrive:', destination: 'smoke-files:',
        excludes: [], dryRunDefault: true, enabled: true });
      const run = await api.runJob(scope, job.id);
      if (!run.dryRun) return false;
      await api.stopJob(scope, run.runId);
      if (await api.bandwidthLimit('1M') !== '1Mi' || !(await api.completedTransfers()).length) return false;
      const vault = (await api.refresh()).remotes.find(({ name }) => name === 'smoke-vault');
      if (vault?.directoryNameEncryption !== false || 'password' in vault.config) return false;
      await api.deleteJob(job.id);
      await api.deleteRemote('smoke-vault');
      await api.deleteRemote('smoke-files');
      return true;
    })()`);
    if (!verified) throw new Error('Phase 2 backend smoke assertions failed.');
    for (const reachable of [true, false]) {
      await until('stop available', () => matches("!!document.querySelector('.daemon-controls .icon-button:enabled')"), abort);
      await ui.click('Stop', '.titlebar');
      await ui.contains('rclone stopped', '.titlebar');
      if (!reachable) await app.daemon.close();
      await until('ready to reconnect', () => matches("!!document.querySelector('.daemon-controls .icon-button:enabled')"), abort);
      await ui.click('Reconnect', '.titlebar');
      if (reachable) await ui.contains('rclone running', '.titlebar');
    }
    await until('visible daemon failure', () => matches(`(() => {
      const notice = document.querySelector('.shell-body > [role="alert"]');
      return !!notice?.querySelector('span')?.textContent.trim() && notice.getBoundingClientRect().top >= document.querySelector('.titlebar').getBoundingClientRect().bottom
        && notice.getBoundingClientRect().bottom <= innerHeight;
    })()`), abort);
    await ui.click('Dismiss', '.shell-body > [role="alert"]');
    const failure = abort();
    if (failure) throw new Error(failure);
    return [...PAGES];
  } finally {
    cdp?.close();
    await app.close();
  }
}
