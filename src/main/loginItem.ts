import { app } from 'electron';
import { win32 } from 'node:path';
import { IS_DEV_BUILD, STORAGE_NAME } from '@shared/app';
import type { AppSettings } from '@shared/settings';
import { argument } from './paths';
import { getSettings, getSettingsProblem } from './settingsStore';

export const LOGIN_MINIMIZED_ARG = '--login-minimized';
// Windows limits Run command lines to 260 characters. https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys
const RUN_COMMAND_MAX_CHARS = 260;
export interface LoginContext { platform: NodeJS.Platform; packaged: boolean; devBuild: boolean; customProfile: boolean; appPath: string; systemRoot: string }

export function loginContext(): LoginContext {
  return {
    platform: process.platform, packaged: app.isPackaged, devBuild: IS_DEV_BUILD,
    customProfile: app.commandLine.hasSwitch('user-data-dir') || argument('--user-data-dir') !== undefined,
    appPath: app.getAppPath(), systemRoot: process.env.SystemRoot ?? 'C:\\Windows',
  };
}

function runCommandLength(path: string, args: string[]): number {
  const quotedArgs = args.map((arg) => /[ \\"]/.test(arg) ? `"${arg}"` : arg);
  return [`"${path}"`, ...quotedArgs].join(' ').length;
}

export function loginItemSettings({ launchAtLogin, startMinimized }: Pick<AppSettings['general'], 'launchAtLogin' | 'startMinimized'>, context = loginContext()): Electron.Settings | null {
  const { platform, packaged, devBuild, customProfile, appPath, systemRoot } = context;
  if (customProfile) return null;
  if (packaged && platform === 'darwin') return { openAtLogin: launchAtLogin };
  if (packaged && platform === 'win32') return {
    openAtLogin: launchAtLogin, args: startMinimized ? [LOGIN_MINIMIZED_ARG] : [], // Preserve --login-minimized for packaged startup.
  };
  if (packaged || !devBuild || platform !== 'win32') return null;
  const path = win32.join(systemRoot, 'System32', 'conhost.exe');
  const args = ['--headless', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', win32.join(appPath, 'scripts', 'dev-launch.ps1'), '-Name', STORAGE_NAME,
    '-RunArgs', 'dev', '-SingleInstance'];
  return runCommandLength(path, args) <= RUN_COMMAND_MAX_CHARS ? { openAtLogin: launchAtLogin, path, args } : null;
}

export function supportsLaunchAtLogin(context = loginContext()): boolean {
  return loginItemSettings({ launchAtLogin: false, startMinimized: false }, context) !== null;
}

let lastLoginSettings: string | undefined;
export function applyLoginSettings(): void {
  if (!supportsLaunchAtLogin() || getSettingsProblem()) return;
  const general = getSettings().general;
  const signature = JSON.stringify([general.launchAtLogin, general.startMinimized]);
  if (lastLoginSettings === signature) return;
  app.setLoginItemSettings(loginItemSettings(general)!);
  lastLoginSettings = signature;
}
