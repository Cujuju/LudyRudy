import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyDevCdp, resolveDevCdpPort, type DevCdpContext } from './identity';

const app = vi.hoisted(() => ({
  isPackaged: false,
  commandLine: { hasSwitch: vi.fn(() => false), appendSwitch: vi.fn() },
  getPath: vi.fn(),
  setName: vi.fn(),
  setAppUserModelId: vi.fn(),
  setPath: vi.fn(),
}));
vi.mock('electron', () => ({ app }));
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(),
  mkdirSync: vi.fn(),
}));

const argv = process.argv;
const dev: DevCdpContext = { devBuild: true, packaged: false, hasExplicitPortSwitch: false, envPort: undefined };

beforeEach(() => {
  app.commandLine.hasSwitch.mockReset();
  app.commandLine.appendSwitch.mockClear();
});
afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
  vi.doUnmock('@shared/app');
});

it.each([
  ['dev build', {}, 9339],
  ['packaged build', { packaged: true }, null],
  ['non-dev build', { devBuild: false }, null],
  ['explicit port', { hasExplicitPortSwitch: true }, null],
  ['custom env port', { envPort: ' 9444 ' }, 9444],
  ['empty env port', { envPort: '' }, 9339],
  ['whitespace env port', { envPort: '  ' }, 9339],
] as const)('resolves the CDP port for %s', (_label, override, expected) => {
  expect(resolveDevCdpPort({ ...dev, ...override })).toBe(expected);
});

it.each(['0', ' OFF ', 'FaLsE', 'disabled', ' NONE ', 'invalid', '65536', '9339.5'])(
  'disables CDP for env port %j',
  (envPort) => expect(resolveDevCdpPort({ ...dev, envPort })).toBeNull(),
);

it('applies both CDP switches for a dev build', () => {
  const appendSwitch = vi.fn();
  expect(applyDevCdp({ ...dev, envPort: '9444' }, { appendSwitch })).toBe(9444);
  expect(appendSwitch.mock.calls).toEqual([
    ['remote-debugging-address', '127.0.0.1'],
    ['remote-debugging-port', '9444'],
  ]);
});

it.each([
  ['disabled', { envPort: 'off' }],
  ['packaged', { packaged: true }],
  ['explicit port', { hasExplicitPortSwitch: true }],
] as const)('appends no CDP switches when %s', (_label, override) => {
  const appendSwitch = vi.fn();
  expect(applyDevCdp({ ...dev, ...override }, { appendSwitch })).toBeNull();
  expect(appendSwitch).not.toHaveBeenCalled();
});

it.each([
  ['dev build', true, false, [], false],
  ['non-dev build', false, false, [], false],
  ['Electron port switch', true, true, [], true],
  ['argv port switch', true, false, ['--remote-debugging-port=9444'], true],
  ['argv port switch after the delimiter', true, false, ['--', '--remote-debugging-port', '9444'], true],
] as const)('configures CDP at module boot for %s', async (_label, devBuild, electronSwitch, args, hasExplicitPortSwitch) => {
  vi.resetModules();
  vi.doMock('@shared/app', async (importOriginal) => ({
    ...await importOriginal<typeof import('@shared/app')>(),
    IS_DEV_BUILD: devBuild,
  }));
  process.argv = ['app', ...args];
  vi.stubEnv('LUDYRUDY_CDP_PORT', undefined);
  app.commandLine.hasSwitch.mockReturnValue(electronSwitch);
  app.getPath.mockReturnValue(tmpdir());

  const { devCdpContext } = await import('./identity');
  expect(devCdpContext()).toEqual({ devBuild, packaged: false, hasExplicitPortSwitch, envPort: undefined });
  expect(app.commandLine.hasSwitch).toHaveBeenCalledWith('remote-debugging-port');
  expect(app.commandLine.appendSwitch.mock.calls).toEqual(devBuild && !hasExplicitPortSwitch ? [
    ['remote-debugging-address', '127.0.0.1'],
    ['remote-debugging-port', '9339'],
  ] : []);
});
