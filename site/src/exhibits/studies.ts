import { Engine, Horizon, Keyhole, Moons, Ripple, Score } from '../art/studies';
import type { Study } from './types';

/** Small works, in the order they hang. */
export const STUDIES: readonly Study[] = [
  {
    id: 'rclone', title: 'Managed rclone', Art: Engine,
    statement: 'rclone is not bundled. The first launch downloads the latest stable release and verifies it. Update, start, stop or restart it from the app. You can also use your own binary or connect to a daemon that is already running.',
  },
  {
    id: 'config-lock', title: 'Config lock', Art: Keyhole,
    statement: 'Protect rclone.conf with a password. LudyRudy stores the password on your computer, encrypted by your operating system.',
  },
  {
    id: 'logs', title: 'Logs', Art: Score,
    statement: 'Follow rclone and the app on one timeline. Filter by level or source, search, pause and copy.',
  },
  {
    id: 'notifications', title: 'Notifications', Art: Ripple,
    statement: 'Know when a mount is ready, a job ends or something fails. Use system notifications or, except on Wayland, an overlay in three styles, placed where you want it.',
  },
  {
    id: 'updates', title: 'Updates', Art: Moons,
    statement: 'Follow stable or nightly builds. Install right away, at a set time, on the next restart or by hand. Every update is verified before it installs.',
  },
  {
    id: 'tray', title: 'Tray', Art: Horizon,
    statement: 'Mount, unmount and control rclone from the system tray or menu bar. Start minimized and close to the tray. On Windows and macOS, launch at login.',
  },
];
