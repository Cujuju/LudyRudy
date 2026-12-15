import { directory, FakeChild, fixture, mocks, registerDaemonIpc } from './rcloneSupervisorTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeSettings } from '@shared/settings';
import { acquireConfigLease } from './configLock';
import * as paths from './paths';
import * as installer from './rcloneInstaller';
import { RcloneClient } from './rcloneClient';
import { openDaemon, type ManagedReady } from './rcloneSupervisor';
import { setTimeout as delay } from 'node:timers/promises';

const stallProbe: typeof fetch = (_url, init) => new Promise((_, reject) => {
  const signal = init!.signal!;
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

describe('RcloneSupervisor', () => {
  it.each(['cli', 'settings'])('attaches using %s, reconnects, and never quits an external daemon', async (source) => {
    if (source === 'cli') {
      mocks.argument.mockImplementation((name) => name === '--rclone-endpoint' ? 'http://localhost:4321' : 'app:auth');
      mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:1234' } }));
    } else mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const fetch = fixture(undefined, 'windows');
    const daemon = openDaemon();
    await daemon.start();
    expect(daemon.current().daemon).toMatchObject({ mode: 'attached', state: 'running', attached: true, endpoint: 'http://localhost:4321/', hostPlatform: 'win32', mountTypes: ['cmount', 'nfsmount'] });
    await daemon.refresh();
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/mount/types'))).toHaveLength(1);
    await daemon.restart();
    await daemon.stop();
    expect(daemon.current().daemon).toMatchObject({ state: 'stopped', attached: false, pid: null, hostPlatform: null, mountTypes: null });
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.localVersion).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([url]) => /quit|unmount/.test(String(url)))).toBe(false);
  });

  it('installs a missing binary on the first restart after clearing an external endpoint', async () => {
    mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const resolve = vi.spyOn(paths, 'resolveRclone').mockReturnValue({ binaryPath: null, binarySource: 'missing' });
    const install = vi.spyOn(installer, 'installRclone').mockImplementationOnce(async () => {
      resolve.mockReturnValue({ binaryPath: '/managed/rclone', binarySource: 'managed' });
      return { state: 'installed', version: 'v1.76.0' };
    });
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture(() => child.close());
    const daemon = openDaemon();
    try {
      await daemon.start();
      expect(install).not.toHaveBeenCalled();
      mocks.settings.mockReturnValue(normalizeSettings(undefined));
      await daemon.restart();
      expect(install).toHaveBeenCalledTimes(1);
      expect(daemon.current().daemon).toMatchObject({ state: 'running', mode: 'managed', binaryPath: '/managed/rclone' });
    } finally {
      resolve.mockRestore();
      install.mockRestore();
      await daemon.stop();
    }
  });

  it('publishes a successful install independently of config readability', async () => {
    mocks.settings.mockReturnValue(normalizeSettings({ daemon: { configPath: directory } }));
    const daemon = openDaemon();
    const install = vi.spyOn(installer, 'installRclone').mockResolvedValueOnce({ state: 'installed', version: 'v1.76.1' });
    try {
      await daemon.updateRclone();
      expect(daemon.current().prereqs).toMatchObject({ rcloneVersion: 'v1.76.1', rcloneUpdate: { state: 'installed' } });
    } finally {
      install.mockRestore();
    }
  });

  it('shares one update through IPC without restarting a running daemon', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture(() => child.close());
    const daemon = openDaemon();
    const { invoke } = registerDaemonIpc(daemon);
    await daemon.start();
    const running = daemon.current().daemon;
    const install = vi.spyOn(installer, 'installRclone').mockImplementationOnce(async (progress) => {
      progress({ state: 'downloading' });
      mocks.localVersion.mockResolvedValue('v1.76.1');
      return { state: 'installed', version: 'v1.76.1' };
    });
    try {
      const first = invoke('rclone:update');
      expect(daemon.current().prereqs.rcloneUpdate?.state).toBe('downloading');
      await Promise.all([first, invoke('rclone:update')]);
      expect(install).toHaveBeenCalledTimes(1);
      expect(daemon.current().prereqs).toMatchObject({ rcloneVersion: 'v1.76.1', rcloneUpdate: { state: 'installed' } });
      expect(daemon.current().daemon).toEqual(running);
      expect(child.kill).not.toHaveBeenCalled();
      expect(mocks.spawn).toHaveBeenCalledTimes(1);
    } finally {
      install.mockRestore();
      await daemon.stop();
    }
  });

  it('clears an attached host platform when its connection fails and detects the next host', async () => {
    mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const daemon = openDaemon();
    fixture(undefined, 'windows');
    await daemon.start();
    expect(daemon.current().daemon.hostPlatform).toBe('win32');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    await daemon.refresh();
    expect(daemon.current().daemon.hostPlatform).toBeNull();
    fixture(undefined, 'linux');
    await daemon.restart();
    expect(daemon.current().daemon.hostPlatform).toBe('linux');
  });

  it('does not send CLI credentials to a settings-only endpoint', async () => {
    mocks.argument.mockImplementation((name) => name === '--rclone-auth' ? `review:${crypto.randomUUID()}` : undefined);
    mocks.settings.mockReturnValue(normalizeSettings({ daemon: { endpoint: 'http://localhost:4321' } }));
    const fetch = fixture();
    const daemon = openDaemon();
    await expect(daemon.start()).rejects.toThrow('require an explicit --rclone-endpoint');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('passes credentials via environment, publishes safe logs, and unmounts before quitting', async () => {
    const child = new FakeChild();
    const rcloneConfigSecret = crypto.randomUUID();
    mocks.password.mockReturnValue(rcloneConfigSecret);
    await writeFile(join(directory, 'rclone.conf'), 'RCLONE_ENCRYPT_V0:\n');
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const log = vi.fn();
    const ready = vi.fn();
    const daemon = openDaemon({ log, ready });
    await daemon.start();
    const configPath = join(directory, 'rclone.conf');
    expect(JSON.parse(await readFile(`${configPath}.ludyrudy.lock`, 'utf8'))).toMatchObject({ owner: 'daemon', childPid: child.pid });
    await expect(openDaemon().start()).rejects.toThrow('Another LudyRudy process');
    await expect(acquireConfigLease(configPath, 'encryption')).rejects.toThrow('Another LudyRudy process');
    expect(daemon.current().daemon).toMatchObject({ mode: 'managed', state: 'running', attached: false, pid: 12 });
    expect(ready).toHaveBeenCalledTimes(1);
    const [binary, args, { env }] = mocks.spawn.mock.lastCall!;
    expect(binary).toBe('/managed/rclone');
    expect(args).toEqual([
      'rcd', '--rc-addr', '127.0.0.1:0', '--config', join(directory, 'rclone.conf'),
      '--cache-dir', join(directory, 'cache'), '--log-file=', '--log-systemd=false', '--syslog=false',
      '--use-json-log', '--log-level', 'INFO', '--ask-password=false', '--rc-no-auth=false',
      '--fs-cache-expire-duration', '2h',
    ]);
    expect(env).toMatchObject({
      RCLONE_RC_USER: expect.stringMatching(/^[0-9a-f]{64}$/),
      RCLONE_RC_PASS: expect.stringMatching(/^[0-9a-f]{64}$/),
      RCLONE_CONFIG_PASS: rcloneConfigSecret,
    });
    for (const secret of [env.RCLONE_RC_USER, env.RCLONE_RC_PASS, rcloneConfigSecret]) expect(args.join(' ')).not.toContain(secret);
    const auth = new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization');
    expect(auth).toBe(`Basic ${Buffer.from(`${env.RCLONE_RC_USER}:${env.RCLONE_RC_PASS}`).toString('base64')}`);
    child.stdout.write('garbage\n{"level":"warning","msg":"Serving remote');
    child.stdout.write(' control on loopback","time":"2026-01-01T00:00:00Z"}\n');
    child.stderr.write(JSON.stringify({ level: 'error', msg: rcloneConfigSecret, token: env.RCLONE_RC_PASS }) + '\n');
    expect(log.mock.calls.at(-2)?.[0]).toEqual({
      source: 'rclone', level: 'warn', ts: '2026-01-01T00:00:00.000Z', message: 'Listening for remote control requests.',
    });
    expect(JSON.stringify(daemon.current().logs)).not.toContain(rcloneConfigSecret);
    await daemon.stop();
    expect(fetch.mock.calls.slice(-2).map(([url]) => new URL(String(url)).pathname)).toEqual(['/mount/unmountall', '/core/quit']);
    expect(child.kill).not.toHaveBeenCalled();
    expect(daemon.current().daemon.state).toBe('stopped');
    (await acquireConfigLease(configPath, 'encryption')).release();
  });

  it('waits for a delayed loopback announcement and retries a transient probe failure', async () => {
    const child = new FakeChild({ announce: false });
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close()).mockRejectedValueOnce(new Error('Connection refused'));
    const daemon = openDaemon({}, { timeoutMs: 1_000 });
    const start = daemon.start();
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    expect(daemon.current().daemon.endpoint).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    const endpoint = 'http://127.0.0.1:55722/';
    child.announce(endpoint);
    await start;
    expect(daemon.current().daemon).toMatchObject({ endpoint, state: 'running' });
    expect(fetch.mock.calls.slice(0, 3).map(([url]) => new URL(String(url)).pathname))
      .toEqual(['/core/version', '/core/version', '/config/listremotes']);
    await daemon.stop();
  });

  it('ignores malformed and non-loopback announcements before sending credentials', async () => {
    const child = new FakeChild({ announce: 'http://example.test:55721/' });
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const daemon = openDaemon();
    const start = daemon.start();
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    for (const url of [
      'http://127.0.0.1:0/', 'http://127.0.0.1:65536/', 'http://127.1:55721/',
      'https://127.0.0.1:55721/', 'http://127.0.0.1@elsewhere.test:55721/', 'http://user@127.0.0.1:55721/',
      'http://127.0.0.1:55721/path', 'http://127.0.0.1:55721/?', 'http://127.0.0.1:55721/#',
    ]) child.announce(url);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(daemon.current().daemon.endpoint).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    const endpoint = 'http://127.0.0.1:55722/';
    child.announce(endpoint);
    child.announce('http://127.0.0.1:55723/');
    await start;
    expect(daemon.current().daemon.endpoint).toBe(endpoint);
    expect(fetch.mock.calls.every(([url]) => new URL(String(url)).origin === new URL(endpoint).origin)).toBe(true);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toMatch(/^Basic /);
    await daemon.stop();
  });

  it.each(['before', 'after'])('reports an early exit %s endpoint discovery once', async (phase) => {
    const announced = phase === 'after';
    const child = announced ? new FakeChild() : new FakeChild({ announce: false });
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture().mockImplementationOnce(stallProbe);
    const crashed = vi.fn();
    const daemon = openDaemon({ crashed });
    const message = 'The managed rclone process exited during startup.';
    const result = expect(daemon.start()).rejects.toThrow(message);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    if (announced) await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    child.close();
    await result;
    expect(fetch).toHaveBeenCalledTimes(announced ? 1 : 0);
    if (announced) expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(crashed).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    expect(daemon.current().daemon).toMatchObject({ state: 'error', endpoint: null, error: message });
    expect(daemon.current().logs.filter((entry) => entry.message === message)).toHaveLength(1);
    (await acquireConfigLease(join(directory, 'rclone.conf'), 'encryption')).release();
  });

  it('spends one deadline on discovery and aborts an in-flight probe at expiry', async () => {
    vi.useFakeTimers();
    const timeoutMs = 100;
    const child = new FakeChild({ announce: false });
    let spawned!: () => void;
    const launched = new Promise<void>((resolve) => { spawned = resolve; });
    mocks.spawn.mockImplementation(() => { spawned(); return child; });
    const fetch = fixture().mockImplementationOnce(stallProbe);
    const daemon = openDaemon({}, { timeoutMs });
    const message = 'The managed rclone daemon did not become ready.';
    const result = expect(daemon.start()).rejects.toThrow(message);
    await launched;
    await vi.advanceTimersByTimeAsync(timeoutMs / 2);
    child.announce('http://127.0.0.1:55721/');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce();
    const signal = fetch.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(timeoutMs / 2);
    expect(signal?.aborted).toBe(true);
    await result;
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(fetch).toHaveBeenCalledOnce();
    expect(daemon.current().daemon).toMatchObject({ state: 'error', endpoint: null, error: message });
    (await acquireConfigLease(join(directory, 'rclone.conf'), 'encryption')).release();
  });

  it('keeps the daemon running when initial stats finish after the startup deadline', async () => {
    vi.useFakeTimers();
    const timeoutMs = 100;
    const statsDelayMs = timeoutMs * 2;
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    let statsRequested!: () => void;
    const requested = new Promise<void>((resolve) => { statsRequested = resolve; });
    const fetch = fixture(() => child.close());
    const fallback = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/core/stats')) {
        statsRequested();
        await new Promise<void>((resolve) => setTimeout(resolve, statsDelayMs));
      }
      return fallback(url, init);
    });
    const daemon = openDaemon({}, { timeoutMs });
    const result = daemon.start().catch((error: unknown) => error);
    await requested;
    expect(daemon.current().daemon.state).toBe('running');
    await vi.advanceTimersByTimeAsync(statsDelayMs);
    expect(await result).toBeUndefined();
    expect(daemon.current().daemon.state).toBe('running');
    expect(child.kill).not.toHaveBeenCalled();
    await daemon.stop();
  });

  it('rejects startup when the managed child exits while initial stats are pending', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const pendingStats = new Promise<Response>(() => {});
    fetch.mockImplementation((url, init) => String(url).endsWith('/core/stats') ? pendingStats : fallback(url, init));
    const daemon = openDaemon();
    const rejected = vi.fn();
    void daemon.start().catch(rejected);
    await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/core/stats'))).toBe(true));
    expect(daemon.current().daemon.state).toBe('running');

    child.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const message = 'The managed rclone process exited during startup.';
    expect(daemon.current().daemon).toMatchObject({ state: 'error', endpoint: null, error: message });
    expect(rejected).toHaveBeenCalledExactlyOnceWith(new Error(message));
  });

  it('passes the startup deadline directly to the config load request', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const callWithSignal = vi.spyOn(RcloneClient.prototype, 'callWithSignal');
    const daemon = openDaemon();
    try {
      await daemon.start();
      await daemon.stop();
      const startupCall = callWithSignal.mock.calls.find(([method]) => method === 'config/listremotes');
      const configLoad = fetch.mock.calls.find(([url]) => String(url).endsWith('/config/listremotes'));
      expect(startupCall?.[1]).toBeInstanceOf(AbortSignal);
      expect(configLoad?.[1]?.signal).toBe(startupCall?.[1]);
    } finally {
      callWithSignal.mockRestore();
    }
  });

  it('runs startup hooks once per managed process across RC reconnects', async () => {
    const first = new FakeChild();
    const second = new FakeChild();
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    let child = first;
    const fetch = fixture(() => child.close());
    const ready = vi.fn<(event: ManagedReady) => void>();
    const daemon = openDaemon({ ready });
    await daemon.start();
    const { signal } = ready.mock.calls[0]![0];
    expect(ready).toHaveBeenCalledExactlyOnceWith({ client: daemon.client(), sessionId: 'fixture-session', signal });
    expect(signal.aborted).toBe(false);
    const fallback = fetch.getMockImplementation()!;
    fetch.mockImplementation((url, init) => String(url).endsWith('/core/version')
      ? Promise.reject(new Error('Temporary connection failure')) : fallback(url, init));
    await daemon.refresh();
    expect(daemon.current().daemon.state).toBe('error');
    fetch.mockImplementation(fallback);
    await daemon.refresh();
    expect(daemon.current().daemon.state).toBe('running');
    expect(ready).toHaveBeenCalledTimes(1);
    expect(daemon.current().logs[0]?.message).toBe('Reconnected to managed rclone.');

    let abortedAtUnmount: boolean | undefined;
    fetch.mockImplementation((url, init) => {
      if (String(url).endsWith('/mount/unmountall')) abortedAtUnmount = signal.aborted;
      return fallback(url, init);
    });
    await daemon.stop();
    expect(abortedAtUnmount).toBe(true);
    fetch.mockImplementation(fallback);
    child = second;
    await daemon.start();
    expect(ready).toHaveBeenCalledTimes(2);
    expect(ready.mock.calls[1]![0].signal.aborted).toBe(false);
    await daemon.stop();
  });

  it('leaves the running child alone if a queued stop precondition fails', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const daemon = openDaemon();
    const start = daemon.start();
    const action = vi.fn(async () => undefined);
    const transition = daemon.whileStopped(action, (running) => {
      if (running) throw new Error('Invalid pending operation');
    });
    await start;
    await expect(transition).rejects.toThrow('Invalid pending operation');
    expect(daemon.current().daemon.state).toBe('running');
    expect(action).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([url]) => /quit|unmount/.test(String(url)))).toBe(false);
    await daemon.stop();
  });

  it('falls back to SIGTERM when graceful quit does not exit', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture();
    const daemon = openDaemon();
    await daemon.start();
    vi.mocked(delay).mockResolvedValueOnce(undefined);
    await daemon.stop();
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  });

  it('publishes crashes and can start a fresh process with new credentials', async () => {
    const first = new FakeChild();
    const second = new FakeChild();
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    fixture(() => second.close());
    const crashed = vi.fn();
    const ready = vi.fn<(event: ManagedReady) => void>();
    const daemon = openDaemon({ crashed, ready });
    await daemon.start();
    first.close();
    expect(ready.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(daemon.current()).toMatchObject({ daemon: { state: 'error', pid: null }, remotes: [] });
    expect(crashed).toHaveBeenCalledTimes(1);
    await daemon.start();
    expect(mocks.spawn.mock.calls[0]?.[2].env.RCLONE_RC_PASS).not.toBe(mocks.spawn.mock.calls[1]?.[2].env.RCLONE_RC_PASS);
    expect(daemon.current().daemon.state).toBe('running');
    await daemon.stop();
    expect(crashed).toHaveBeenCalledTimes(1);
  });

  it('retains only the most recent parsed log entries', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    fixture(() => child.close());
    const daemon = openDaemon();
    await daemon.start();
    for (let index = 0; index < 210; index++) child.stdout.write('{"level":"notice","msg":"a log"}\n');
    expect(daemon.current().logs).toHaveLength(200);
    expect(daemon.current().logs.every((line) => line.source === 'rclone')).toBe(true);
    await daemon.stop();
  });
});
