import { afterEach, expect, it, vi } from 'vitest';
import { loginItemSettings, type LoginContext } from './loginItem';

const context: LoginContext = { platform: 'win32', packaged: true, devBuild: false, customProfile: false, appPath: 'C:\\Dev Projects\\LudyRudy', systemRoot: 'D:\\Windows' };
const dev = { packaged: false, devBuild: true };
const devItem = { openAtLogin: true, path: 'D:\\Windows\\System32\\conhost.exe' };
const devArgs = ['--headless', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\Dev Projects\\LudyRudy\\scripts\\dev-launch.ps1',
  '-Name', 'ludyRudy', '-RunArgs', 'dev', '-SingleInstance'];
vi.mock('electron', () => ({ app: { isPackaged: true, commandLine: { hasSwitch: () => false }, getAppPath: () => context.appPath } }));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['Windows packaged', {}, false, { openAtLogin: true, args: [] }],
  ['Windows packaged minimized', {}, true, { openAtLogin: true, args: ['--login-minimized'] }],
  ['macOS packaged', { platform: 'darwin' }, true, { openAtLogin: true }],
  ['Linux packaged', { platform: 'linux' }, false, null],
  ['Windows custom profile', { customProfile: true }, false, null],
  ['Windows unpackaged preview', { packaged: false }, false, null],
  ['macOS dev', { ...dev, platform: 'darwin' }, false, null],
  ['Windows dev', dev, true, { ...devItem, args: devArgs }],
] as const)('returns login settings for %s', (_label, override, startMinimized, expected) => {
  expect(loginItemSettings({ launchAtLogin: true, startMinimized }, { ...context, ...override })).toEqual(expected);
});

it.each([[260, true], [261, false]])('handles a %i-character Windows dev Run command', (length, supported) => {
  const basePath = 'C:\\Dev\\x';
  const quotedArgs = devArgs.map((arg) => arg.startsWith(context.appPath) ? `"${arg.replace(context.appPath, basePath)}"` : arg);
  const baseLength = [`"${devItem.path}"`, ...quotedArgs].join(' ').length;
  const appPath = basePath + 'x'.repeat(length - baseLength);
  const args = devArgs.map((arg) => arg.replace(context.appPath, appPath));
  const item = loginItemSettings({ launchAtLogin: true, startMinimized: false }, { ...context, ...dev, appPath });
  expect(item).toEqual(supported ? { ...devItem, args } : null);
});

it('disables login items for a profile after the switch delimiter', () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', argv: ['app', '--', '--user-data-dir=custom-profile'] });
  expect(loginItemSettings({ launchAtLogin: true, startMinimized: false })).toBeNull();
});
