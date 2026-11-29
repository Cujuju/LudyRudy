/**
 * Stable or nightly updates from UPDATE_REPO (@cujuju/electron-updates), verified with the built-in Ed25519 key.
 * Same path on every OS; downloads and installs follow the user's update settings.
 */
import { app, net } from 'electron';
import { createUpdater, type UpdateChannel as PkgUpdateChannel, type UpdateStatus as PkgUpdateStatus } from '@cujuju/electron-updates';
import { APP_NAME } from '@shared/app';
import type { UpdateStatus } from '@shared/types';
import { UPDATE_REPO, UPDATE_SIGNATURE_CONTEXT, type UpdateChannel } from '@shared/updateFeed';
import { profileFile } from './paths';
import { getSettings } from './settingsStore';

type AssertEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type AssertTrue<T extends true> = T;
export type UpdateContractCheck = [
  AssertTrue<AssertEqual<UpdateChannel, PkgUpdateChannel>>,
  AssertTrue<AssertEqual<UpdateStatus, PkgUpdateStatus>>,
];

export const installsOnQuit = () => getSettings().updates.autoInstall === 'restart';

export const updates = createUpdater({
  app,
  appName: APP_NAME,
  repo: UPDATE_REPO,
  publicKey: __UPDATE_PUBLIC_KEY__,
  signatureContext: UPDATE_SIGNATURE_CONTEXT,
  channel: () => getSettings().updates.channel,
  autoDownload: () => getSettings().updates.autoInstall !== 'off',
  installOnQuit: installsOnQuit,
  dir: profileFile('updates'),
  fetch: (url, init) => net.fetch(url, init),
});
