import { Cdp, freePort, until } from './cdp.mts';
import { launchDemo } from './launch.mts';
import { VAULT_MOUNT } from './fixtures.mts';
import { openPage, PAGES } from './pages.mts';
import { verifyBrowser, verifyLargeBrowserListing } from './smokeBrowser.mts';
import { createSmokeDriver } from './smokeDriver.mts';
import { verifyDashboard, verifyLogs, verifyMounts, verifyRemotes, verifySettings, verifyTransfers } from './smokePages.mts';

const EXPECTED_REMOTES = ['gdrive', 'gdrive-vault', 'b2-backups', 's3-media', 'nas-sftp'];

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
    for (const label of PAGES) await openPage(page, label, abort);
    const ui = createSmokeDriver(page, abort);
    await verifyDashboard(ui);
    await verifyMounts(ui);
    await verifyRemotes(ui);
    await verifyBrowser(ui, app.daemon);
    await verifyLargeBrowserListing(ui, app.daemon);
    await verifyTransfers(ui, app.daemon);
    await verifyLogs(ui);
    await verifySettings(ui);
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
      const vaultFiles = await api.browse('gdrive-vault', '');
      if (vaultFiles.find(({ name }) => name === 'journal.txt')?.encrypted !== 'encrypted-journal') return false;
      const mountPoint = '${process.platform === 'win32' ? 'Z:/' : '/demo/smoke'}';
      const options = { name: 'Smoke', remote: 'smoke-files', remotePath: '', mountPoint, autoMount: false,
        vfsCacheMaxSize: '', vfsCacheMaxAge: '', readOnly: true, extraFlags: [] };
      if ((await api.createRemote({ name: 'smoke-files', type: 'memory', parameters: {} })).state !== 'complete') return false;
      if (${process.platform !== 'win32'}) {
        const literal = ${JSON.stringify('literal\\name\r\n')};
        await api.mkdir(scope, 'smoke-files', literal);
        if (!(await api.browse('smoke-files', '')).some((entry) => entry.path === literal)) return false;
        await api.purge(scope, 'smoke-files', literal);
        if ((await api.browse('smoke-files', '')).some((entry) => entry.path === literal)) return false;
      }
      if ((await api.createCryptRemote({ name: 'smoke-vault', targetRemote: 'smoke-files', targetPath: 'vault',
        password: await api.generateSecret(), filenameEncryption: 'standard', directoryNameEncryption: true })).state !== 'complete') return false;
      if ((await api.updateRemote({ name: 'smoke-vault', type: 'crypt', parameters: { directory_name_encryption: false } })).state !== 'complete') return false;
      await api.testRemote('smoke-files');
      await api.mkdir(scope, 'smoke-files', 'folder');
      await api.copyFile(scope, 'gdrive', 'schedule.pdf', 'smoke-files', 'folder/copy.pdf');
      await api.copyFile(scope, 'gdrive', 'schedule.pdf', 'smoke-files', 'folder/occupied.pdf');
      const collidingMove = await api.moveFile(scope, 'smoke-files', 'folder/copy.pdf', 'smoke-files', 'folder/occupied.pdf')
        .then(() => false, (error) => error.message.includes('destination already exists'));
      if (!collidingMove || !(await api.stat('smoke-files', 'folder/copy.pdf'))) return false;
      await api.moveFile(scope, 'smoke-files', 'folder/copy.pdf', 'smoke-files', 'folder/moved.pdf');
      if (!(await api.stat('smoke-files', 'folder/moved.pdf')) || (await api.stat('smoke-files', 'folder/copy.pdf'))) return false;
      await api.deleteFile(scope, 'smoke-files', 'folder/moved.pdf');
      await api.purge(scope, 'smoke-files', 'folder');
      if (await api.stat('smoke-files', 'folder')) return false;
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
      await api.deleteRemote('smoke-vault');
      await api.deleteRemote('smoke-files');
      return true;
    })()`);
    if (!verified) throw new Error('Phase 2 backend smoke assertions failed.');
    const failure = abort();
    if (failure) throw new Error(failure);
    return [...PAGES];
  } finally {
    cdp?.close();
    await app.close();
  }
}
