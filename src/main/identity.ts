import { app } from 'electron';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appIdentity, IS_DEV_BUILD } from '@shared/app';
import { argument } from './paths';

export const DEV_CDP_HOST = '127.0.0.1';
export const DEV_CDP_PORT = 0;
export const DEV_CDP_PORT_ENV = 'LUDYRUDY_CDP_PORT';
export const MIN_PORT = 1;
export const MAX_PORT = 65_535;

const DEV_CDP_OPT_OUT_VALUES = new Set(['off', 'false', 'disabled', 'none']);

export interface DevCdpContext {
  devBuild: boolean;
  packaged: boolean;
  hasExplicitPortSwitch: boolean;
  envPort: string | undefined;
}

export function devCdpContext(): DevCdpContext {
  return {
    devBuild: IS_DEV_BUILD,
    packaged: app.isPackaged,
    hasExplicitPortSwitch: app.commandLine.hasSwitch('remote-debugging-port') || argument('--remote-debugging-port') !== undefined,
    envPort: process.env[DEV_CDP_PORT_ENV],
  };
}

export function resolveDevCdpPort(context: DevCdpContext): number | null {
  if (!context.devBuild || context.packaged || context.hasExplicitPortSwitch) return null;

  const envPort = context.envPort?.trim().toLowerCase();
  if (!envPort) return DEV_CDP_PORT;
  if (DEV_CDP_OPT_OUT_VALUES.has(envPort) || !/^\d+$/.test(envPort)) return null;

  const port = Number(envPort);
  return port === DEV_CDP_PORT || (port >= MIN_PORT && port <= MAX_PORT) ? port : null;
}

export function applyDevCdp(
  context = devCdpContext(),
  commandLine: Pick<Electron.CommandLine, 'appendSwitch'> = app.commandLine,
): number | null {
  const port = resolveDevCdpPort(context);
  if (port === null) return null;
  commandLine.appendSwitch('remote-debugging-address', DEV_CDP_HOST);
  commandLine.appendSwitch('remote-debugging-port', String(port));
  return port;
}

applyDevCdp();

const identity = appIdentity(IS_DEV_BUILD);
const userData = argument('--user-data-dir');
app.setName(identity.name);
app.setAppUserModelId(identity.id);
if (userData !== undefined || IS_DEV_BUILD) {
  if (userData === '') throw new Error('--user-data-dir requires a directory.');
  const dir = userData ? resolve(userData) : join(app.getPath('appData'), identity.name);
  mkdirSync(dir, { recursive: true });
  app.setPath('userData', dir);
}
