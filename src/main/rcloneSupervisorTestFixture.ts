import { afterEach, beforeEach, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import type { ipcMain } from 'electron';
import type { AppSnapshot } from '@shared/ipc';
import { normalizeSettings } from '@shared/settings';
import { registerIpc } from './ipc';
import { openJobManager } from './jobManager';
import { openMountManager } from './mountManager';
import { openAuth } from './rcloneAuth';
import { createSnapshotPublisher, openDaemon, startPolling } from './rcloneSupervisor';
import { openRemotes } from './remoteService';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  argument: vi.fn<(name: string) => string | undefined>(),
  settings: vi.fn(),
  password: vi.fn(),
  profileFile: vi.fn(),
  localVersion: vi.fn<() => Promise<string | null>>(),
  handle: vi.fn<typeof ipcMain.handle>(),
  sender: { mainFrame: {} },
}));

export { mocks };

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0.0.0' },
  ipcMain: { handle: mocks.handle, on: vi.fn() }, dialog: {}, shell: {},
}));
vi.mock('./updater', () => ({ updates: { status: vi.fn(), check: vi.fn(), download: vi.fn(), quitAndInstall: vi.fn() } }));
vi.mock('./window', () => ({ mainWindow: () => ({ webContents: mocks.sender }), isQuitting: () => false }));
vi.mock('node:child_process', async (importOriginal) => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: mocks.spawn }));
vi.mock('node:timers/promises', { spy: true });
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, linkSync: vi.fn(fs.linkSync), readFileSync: vi.fn(fs.readFileSync), rmSync: vi.fn(fs.rmSync) };
});
vi.mock('./paths', () => ({
  argument: mocks.argument, profileFile: mocks.profileFile,
  resolveRclone: () => ({ binaryPath: '/bundled/rclone', binarySource: 'bundled' }),
}));
vi.mock('./prereqs', () => ({
  mountBackend: () => ({ available: true, name: 'FUSE', details: '', installUrl: '' }),
  localVersion: mocks.localVersion,
}));
vi.mock('./settingsStore', () => ({ getSettings: mocks.settings, readConfigPassword: mocks.password }));

export class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 12;
  kill = vi.fn(() => { this.close(); return true; });

  constructor({ announce = 'http://127.0.0.1:55721/' }: { announce?: string | false } = {}) {
    super();
    if (announce !== false) this.announce(announce);
  }

  announce(url: string): void {
    this.stderr.write(JSON.stringify({ level: 'notice', msg: `Serving remote control on ${url}` }) + '\n');
  }

  close(): void {
    this.stdout.end();
    this.stderr.end();
    this.emit('close', 0);
  }
}

export function fixture(quit: () => void = () => {}, os?: string) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
    switch (new URL(String(input)).pathname) {
      case '/core/version': return Response.json({ version: 'v1.76.0', os });
      case '/core/pid': return Response.json({ pid: 12 });
      case '/job/list': return Response.json({ jobids: [], executeId: 'fixture-session' });
      case '/config/paths': {
        const args = mocks.spawn.mock.lastCall?.[1] as string[] | undefined;
        return Response.json({ config: args?.[args.indexOf('--config') + 1] ?? '/fixture/rclone.conf' });
      }
      case '/config/listremotes': return Response.json({ remotes: ['drive'] });
      case '/config/dump': return Response.json({ drive: { type: 'drive' } });
      case '/core/command': return Response.json({ error: false, result: '[\n]\n' });
      case '/mount/listmounts': return Response.json({ mountPoints: [] });
      case '/mount/types': return Response.json({ mountTypes: ['cmount', 'nfsmount'] });
      case '/core/stats': return Response.json({ bytes: 0, totalBytes: 0, speed: 0, eta: null, transfers: 0, totalTransfers: 0, checks: 0, errors: 0 });
      case '/core/bwlimit': return Response.json({ rate: 'off' });
      case '/core/quit': quit(); return Response.json({});
      default: return Response.json({});
    }
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

export function attachedDaemon(change?: () => void) {
  mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
  return openDaemon({ change });
}

export function registerDaemonIpc(daemon: ReturnType<typeof openDaemon>, settings = normalizeSettings(undefined)) {
  const send = vi.fn<(snapshot: AppSnapshot) => void>();
  const publisher = createSnapshotPublisher(daemon.current, send);
  publisher.publish();
  send.mockClear();
  const auth = openAuth(vi.fn());
  const context = { ...daemon, platform: () => daemon.current().daemon.hostPlatform, notify: vi.fn() };
  const saveMounts = vi.fn((mounts: typeof settings.mounts) => { settings.mounts = mounts; });
  const saveJobs = vi.fn((jobs: typeof settings.jobs) => { settings.jobs = jobs; });
  const mounts = openMountManager({
    ...context, profiles: () => settings.mounts, save: saveMounts, defaults: () => 'off',
    managed: () => false, mountBackendAvailable: () => true, reveal: vi.fn(),
  });
  registerIpc({
    daemon, auth, remotes: openRemotes({
      ...context, references: () => ({ profiles: settings.mounts, jobs: settings.jobs, configId: daemon.current().daemon.configId }),
    }, auth), mounts,
    jobs: openJobManager({
      ...context, jobs: () => settings.jobs, save: saveJobs, hasRemote: () => true, change: vi.fn(),
      store: { load: () => [], save: vi.fn() },
    }),
    current: daemon.current, refresh: daemon.refresh, ...publisher, sendNotice: vi.fn(),
  });
  const event = { sender: mocks.sender, senderFrame: mocks.sender.mainFrame } as Electron.IpcMainInvokeEvent;
  return {
    send, mounts, saveMounts, saveJobs,
    invoke: (channel: string, ...args: unknown[]) => mocks.handle.mock.calls.find(([method]) => method === channel)![1](event, ...args),
  };
}

export function recordPolling(
  daemon: ReturnType<typeof openDaemon>,
  { pollJobs = () => Promise.resolve(), current = daemon.current } = {},
) {
  const samples: { at: number; snapshot: AppSnapshot }[] = [];
  const errors: unknown[] = [];
  const publisher = createSnapshotPublisher(current, (snapshot) => samples.push({ at: Date.now(), snapshot }));
  publisher.publish();
  samples.length = 0;
  const stop = startPolling(daemon, pollJobs, publisher, (error) => { errors.push(error); });
  return { samples, publish: publisher.publish, stop: (expectedErrors: unknown[] = []) => { stop(); expect(errors).toEqual(expectedErrors); } };
}

export let directory: string;
beforeEach(async () => {
  vi.resetAllMocks();
  directory = await mkdtemp(join(process.cwd(), '.supervisor-test-'));
  mocks.profileFile.mockImplementation((name: string) => join(directory, name));
  mocks.settings.mockReturnValue(normalizeSettings(undefined));
  mocks.localVersion.mockResolvedValue('v1.76.0');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});
