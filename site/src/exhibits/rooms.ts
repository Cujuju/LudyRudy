import { MOUNT_OPTION_CATALOG } from '@shared/mountOptions';
import { THEMES } from '@shared/themes';
import { Branches } from '../art/Branches';
import { Cipher } from '../art/Cipher';
import { Collection } from '../art/Collection';
import { Correspondence } from '../art/Correspondence';
import { Current } from '../art/Current';
import { DashboardPlate } from '../art/DashboardPlate';
import { Homage } from '../art/Homage';
import type { Room } from './types';

const darkThemes = THEMES.filter(({ scheme }) => scheme === 'dark').length;

/** Large works, in the order they hang. */
export const ROOMS: readonly Room[] = [
  {
    id: 'mounts', title: 'Mounts', hang: 'full', Art: DashboardPlate,
    statement: 'Open a remote or a vault as a drive. The Dashboard traces each drive to the storage behind it, with live speed and recent job runs.',
    features: [
      'Mount to any folder, or pick a free drive letter on Windows',
      'Mount automatically when rclone starts',
      'Make a drive read-only',
      'Cache off, minimal, writes or full, with size and age limits',
      `${MOUNT_OPTION_CATALOG.length} mount and cache options across the three systems, plus raw flags`,
      'Unmount one drive or all of them',
    ],
    note: 'Needs WinFsp on Windows, FUSE-T or macFUSE on macOS, or FUSE 3 on Linux. macOS can also use rclone’s built-in NFS mount.',
  },
  {
    id: 'remotes', title: 'Remotes', hang: 'right', Art: Collection,
    statement: 'Connect the storage you already have. Sign in through your browser, or enter a host and keys.',
    features: [
      'See each remote with its vaults and mounts',
      'Test a connection',
      'Check used and free space',
      'Edit a remote without starting over',
      'Remotes still in use are protected from deletion',
      'Remotes defined by environment variables are listed too',
    ],
    screen: { name: 'storage', page: 'Storage', alt: 'Storage page listing remotes with their mounts, and details for a Google Drive remote with an encrypted vault' },
  },
  {
    id: 'vaults', title: 'Vaults', hang: 'full', Art: Cipher,
    statement: 'Encrypt files before they are uploaded. Your provider stores what it cannot read.',
    features: [
      'Encrypt or obfuscate file names',
      'Encrypt folder names too',
      'Generate a 256-bit password and salt',
      'Reuse another vault’s settings as a template',
      'Set up a mount as soon as the vault is created',
    ],
  },
  {
    id: 'browser', title: 'Browser', hang: 'left', Art: Branches,
    statement: 'Look through any remote or vault without mounting it.',
    features: [
      'Upload and download files',
      'Create folders, rename, move and delete',
      'View as a list or a grid',
      'Filter by name, sort, and choose columns',
      'Check size, type and date for any file',
    ],
    note: 'Uploads and downloads need the rclone daemon that LudyRudy runs.',
    screen: { name: 'browser', page: 'Browser', alt: 'Browser page showing folders and a PDF on a Google Drive remote, with file details' },
  },
  {
    id: 'transfers', title: 'Transfers', hang: 'full', Art: Current,
    statement: 'Watch every file move, and decide how fast.',
    features: [
      'Speed over the last 60 seconds',
      'Progress, speed and time left for each file',
      'Limit bandwidth with a preset or your own rate',
      'Jump from a finished transfer to its folder',
    ],
    screen: { name: 'transfers', page: 'Transfers', alt: 'Transfers page with live speed, one active transfer, bandwidth limits and two saved jobs' },
  },
  {
    id: 'jobs', title: 'Jobs', hang: 'right', Art: Correspondence,
    statement: 'Save a copy or a sync between any two places, and run it when you need it.',
    features: [
      'Preview any job with a dry run',
      'Confirm before a sync that can delete',
      'Skip files with exclude patterns',
      'Stop a running job',
      'Review recent runs and their errors',
    ],
  },
  {
    id: 'themes', title: 'Themes', hang: 'full', Art: Homage,
    statement: 'Choose a theme. This page changes with it, as the app does.',
    features: [
      `${darkThemes} dark themes and ${THEMES.length - darkThemes} light`,
      'Follow your system’s light or dark setting',
      'Four sidebar icon styles: frosted glass, Relay, neon and ink, and tiles',
    ],
    screen: { name: 'appearance', page: 'Appearance', alt: 'Appearance settings with ten theme previews and sidebar icon styles' },
  },
];
