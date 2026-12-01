import { app, Menu, nativeImage, Tray } from 'electron';
import { APP_NAME } from '@shared/app';
import type { AppSnapshot } from '@shared/ipc';
import type { MountProfile } from '@shared/types';
import type { openMountManager } from './mountManager';
import { appIconPath } from './paths';
import type { RcloneSupervisor } from './rcloneSupervisor';
import { enableTrayHiding, isQuitting, showMainWindow } from './window';

const TRAY_IMAGE_WIDTH = 18;

export function createTray(daemon: RcloneSupervisor, mounts: ReturnType<typeof openMountManager>, refresh: () => void, report: (error: unknown) => void) {
  const image = nativeImage.createFromPath(appIconPath()).resize({ width: TRAY_IMAGE_WIDTH });
  let tray: Tray;
  try {
    tray = new Tray(image);
  } catch (error) {
    console.error('[tray] Could not create the system tray:', error);
    return undefined;
  }
  enableTrayHiding();
  tray.on('click', showMainWindow);
  let current = '';
  const click = (action: () => Promise<unknown>) => () => { void action().then(refresh, report); };
  return ({ daemon: { state, configId, sessionId }, mounts: active }: AppSnapshot, profiles: MountProfile[]) => {
    const quickMounts = profiles.filter((profile) => configId !== null && profile.configId === configId).map(({ id, name }) => {
      const mounted = active.find((mount) => mount.profileId === id);
      return { id, name, mounted };
    });
    const signature = JSON.stringify([state, sessionId, configId, quickMounts]);
    if (current === signature) return;
    current = signature;
    const running = state === 'running';
    tray.setToolTip(`${APP_NAME} · rclone ${state}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: showMainWindow },
      { label: `rclone: ${state}`, enabled: false },
      { label: 'Start daemon', enabled: state === 'stopped', click: click(daemon.start) },
      { label: 'Stop daemon', enabled: running || state === 'error', click: click(daemon.stop) },
      { label: 'Restart daemon', enabled: state !== 'starting', click: click(daemon.restart) },
      ...quickMounts.map(({ id, name, mounted }) => ({
        label: `${mounted ? 'Unmount' : 'Mount'} ${name}`, enabled: running && sessionId !== null,
        click: click(async () => {
          const recheck = () => daemon.requireScope(sessionId ? { sessionId, configId } : null);
          await recheck();
          return mounted ? mounts.unmount(mounted.id, recheck) : mounts.mountProfile(id, recheck);
        }),
      })),
      { type: 'separator' },
      {
        label: `Restart ${APP_NAME}`,
        click: () => {
          if (isQuitting()) return;
          app.relaunch();
          app.quit();
        },
      },
      { label: `Quit ${APP_NAME}`, click: () => { if (!isQuitting()) app.quit(); } },
    ]));
  };
}
