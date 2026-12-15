import './identity';
import { app, nativeTheme, shell } from 'electron';
import { APP_NAME } from '@shared/app';
import { EVENTS } from '@shared/ipc';
import { appNotice } from '@shared/notice';
import { minuteToClock, setHourCycle } from '@shared/timeFormat';
import { installAppMenu } from './appMenu';
import { systemHourCycle } from './hourCycle';
import { registerIpc } from './ipc';
import { openJobManager } from './jobManager';
import { openJobRunStore } from './jobRunStore';
import { applyLoginSettings, LOGIN_MINIMIZED_ARG } from './loginItem';
import { openMountManager, type Notify } from './mountManager';
import { startNotices } from './notifier';
import { profileFile } from './paths';
import { installRclone, needsRcloneInstall } from './rcloneInstaller';
import { openAuth } from './rcloneAuth';
import { createSnapshotPublisher, errorMessage, openDaemon, startPolling } from './rcloneSupervisor';
import { openRemotes } from './remoteService';
import { getSettings, onSettingsChange, updateSettings } from './settingsStore';
import { createTray } from './tray';
import { startUpdateInstaller } from './updateInstaller';
import { updates } from './updater';
import { createActivationGate, createMainWindow, isQuitting, mainWindow, markQuitting, syncWindowBackground } from './window';

// Dev loads package.json, which has no real version; packaged builds carry it (electron-builder.ts).
if (!app.isPackaged) app.setVersion(__APP_VERSION__);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const activation = createActivationGate();
  app.on('second-instance', activation.activate);
  app.on('activate', activation.activate);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

  void app.whenReady().then(async () => {
    if (process.argv.includes('--install-rclone')) {
      if (needsRcloneInstall()) await installRclone(() => {});
      app.exit(0);
      return;
    }
    setHourCycle(systemHourCycle());
    const send = (channel: string, payload: unknown) => {
      if (!isQuitting()) mainWindow()?.webContents.send(channel, payload);
    };
    const notices = startNotices();
    const sendNotice = notices.notify;
    const notify: Notify = (kind, title, body) => sendNotice(appNotice(kind, { title, body }));
    const daemon = openDaemon({
      log: (entry) => send(EVENTS.onLog, entry),
      change: () => { publish(); settleDisconnectedJobs(); },
      crashed: () => {
        if (getSettings().notifications.daemonErrors) notify('daemonCrashed', 'rclone stopped unexpectedly', 'Restart the daemon to reconnect.');
      },
      ready: (event) => {
        if (getSettings().mounts.some((profile) => profile.autoMount)) {
          void mounts.autoMount(event).then(() => {
            if (daemon.isCurrentClient(event.client)) return refreshMounts();
          }).catch(report);
        }
      },
    });
    const auth = openAuth((session) => send(EVENTS.onAuth, session));
    const platform = () => daemon.current().daemon.hostPlatform;
    const remotes = openRemotes({
      client: daemon.client, isCurrentClient: daemon.isCurrentClient, platform,
      references: () => {
        const { mounts, jobs } = getSettings();
        return { profiles: mounts, jobs, configId: daemon.current().daemon.configId };
      },
    }, auth);
    const mounts = openMountManager({
      verifyIdentity: daemon.verifyIdentity, logInfo: daemon.logInfo,
      client: daemon.client, profiles: () => getSettings().mounts, save: (mounts) => { updateSettings({ mounts }); },
      defaults: () => getSettings().daemon.defaultVfsCacheMode, managed: () => daemon.current().daemon.mode === 'managed',
      mountBackendAvailable: () => daemon.current().prereqs.mountBackend.available,
      platform,
      reveal: (path) => shell.openPath(path), notify,
    });
    let jobsPoll: Promise<void> | undefined;
    const jobs = openJobManager({
      verifyIdentity: daemon.verifyIdentity,
      managedProcess: daemon.managedProcess,
      client: daemon.client, isCurrentClient: daemon.isCurrentClient, jobs: () => getSettings().jobs, save: (jobs) => { updateSettings({ jobs }); },
      store: openJobRunStore(profileFile('job-runs.json')),
      platform,
      hasRemote: (name) => daemon.current().remotes.some((remote) => remote.name === name),
      notify, change: () => { publishIfChanged(); settleDisconnectedJobs(); },
    });
    const pollJobs = () => jobsPoll ??= Promise.resolve().then(jobs.poll).finally(() => { jobsPoll = undefined; });
    function settleDisconnectedJobs() {
      if (daemon.current().daemon.state !== 'stopped' || !jobs.runs().some(({ state }) => state === 'running' || state === 'reconnecting')) return;
      // Stopped daemons skip periodic polling. Reconcile stale job runs on state changes.
      void Promise.resolve(jobsPoll).catch(report).then(jobs.poll).catch(report);
    }
    const current = () => ({ ...daemon.current(), jobRuns: jobs.runs() });
    const refresh = async () => {
      await daemon.refreshLocal();
      await Promise.all([daemon.refresh().then(() => publishIfChanged()), pollJobs()]);
      return current();
    };
    const refreshMounts = async () => {
      await daemon.refreshMounts();
      return publishIfChanged();
    };

    const report = (error: unknown) => console.error('[rclone]', errorMessage(error));
    const updateTray = createTray(daemon, mounts, () => { void refreshMounts().catch(report); }, report);
    let announcedError: string | null = null;
    const publisher = createSnapshotPublisher(current, (snapshot) => {
      send(EVENTS.onSnapshot, snapshot);
      updateTray?.(snapshot, getSettings().mounts);
      const { error, mode } = snapshot.daemon;
      if (mode === 'attached' && error && error !== announcedError && getSettings().notifications.daemonErrors) {
        notify('daemonError', 'rclone connection failed', error);
      }
      announcedError = error;
    });
    const { publish, publishIfChanged } = publisher;

    installAppMenu();
    registerIpc({ daemon, mounts, jobs, auth, remotes, current, refresh, publish, publishIfChanged, sendNotice });
    updates.on('status', (status) => send(EVENTS.onUpdateStatus, status));
    updates.on('found', (version) => {
      const { autoInstall, installMinute } = getSettings().updates;
      const time = minuteToClock(installMinute);
      const bodies = {
        off: `${APP_NAME} ${version} is ready to download in Settings → Updates.`,
        now: `${APP_NAME} ${version} is downloading and installs when it is ready.`,
        scheduled: `${APP_NAME} ${version} is downloading and installs at ${time}.`,
        restart: `${APP_NAME} ${version} is downloading and installs the next time ${APP_NAME} quits.`,
      };
      sendNotice(appNotice('updateFound', { target: 'updates', title: 'Update available', body: bodies[autoInstall], short: `${APP_NAME} ${version}` }));
    });
    onSettingsChange((next, prev) => {
      applyLoginSettings();
      syncWindowBackground();
      if (next.updates.autoCheck !== prev.updates.autoCheck) updates.setAutoCheck(next.updates.autoCheck);
      if (next.updates.channel !== prev.updates.channel) void updates.check();
      send(EVENTS.onSettings, next);
      updateTray?.(current(), next.mounts);
    });
    nativeTheme.on('updated', syncWindowBackground);
    applyLoginSettings();
    const minimized = process.argv.includes(LOGIN_MINIMIZED_ARG) || getSettings().general.startMinimized;
    createMainWindow(minimized);
    activation.markInitialized();
    startUpdateInstaller();
    updates.setAutoCheck(getSettings().updates.autoCheck);
    publish();
    settleDisconnectedJobs();
    const stopPolling = startPolling(daemon, pollJobs, publisher, report);
    app.on('before-quit', (event) => {
      if (isQuitting()) return;
      event.preventDefault();
      markQuitting();
      stopPolling();
      void Promise.allSettled([auth.stop(), daemon.stop()]).then((results) => {
        for (const result of results) {
          if (result.status === 'rejected') {
            report(result.reason);
            process.exitCode = 1;
          }
        }
      }).finally(() => {
        notices.destroy();
        // Defer past before-quit so macOS finishes cancelling before re-entering quit; app.quit() emits 'quit' for staged updates.
        setTimeout(() => app.quit(), 0);
      });
    });
    if (needsRcloneInstall()) {
      await daemon.updateRclone().catch(report);
      if (isQuitting() || !daemon.current().prereqs.rcloneInstalled) return;
    }
    if (daemon.current().daemon.mode === 'attached' || getSettings().daemon.autoStart) void daemon.start().catch(report);
    else void daemon.refreshLocal().then(publish).catch(report);
  }).catch((error: unknown) => {
    console.error('[startup]', error);
    app.exit(1);
  });
}
