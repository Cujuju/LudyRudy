import { FakeChild, attachedDaemon, fixture, mocks, registerDaemonIpc } from './rcloneSupervisorTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { INVOKE } from '@shared/ipc';
import { openDaemon } from './rcloneSupervisor';

describe('RcloneSupervisor', () => {
  it('changes remote revision for a config-only edit without exposing the edited value', async () => {
    mocks.argument.mockImplementation((name) => name === '--rclone-endpoint' ? 'http://localhost:4321' : undefined);
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    let dump = { drive: { type: 'drive', token: crypto.randomUUID() } };
    fetch.mockImplementation((url, init) => new URL(String(url)).pathname === '/config/dump'
      ? Promise.resolve(Response.json(dump)) : fallback(url, init));
    const daemon = openDaemon();
    await daemon.start();
    const initial = daemon.current();
    await daemon.refresh();
    expect(daemon.current().remoteRevision).toBe(initial.remoteRevision);

    dump = { drive: { type: 'drive', token: crypto.randomUUID() } };
    await daemon.refresh();
    expect(daemon.current().remoteRevision).toBeGreaterThan(initial.remoteRevision);
    expect(daemon.current().remotes).toEqual(initial.remotes);
    expect(JSON.stringify(daemon.current())).not.toContain(dump.drive.token);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/fscache/clear');
    await daemon.stop();
  });

  it('clears the managed FS cache for config changes and retries a failed clear', async () => {
    const child = new FakeChild();
    mocks.spawn.mockReturnValue(child);
    const fetch = fixture(() => child.close());
    const fallback = fetch.getMockImplementation()!;
    const clear = vi.fn(() => Response.json({}));
    let scope = 'drive';
    const token = { access_token: crypto.randomUUID(), expiry: '2026-01-01T00:00:00Z', refresh_token: crypto.randomUUID() };
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/dump': return Response.json({ drive: { type: 'drive', scope, token: JSON.stringify(token) } });
        case '/fscache/clear': return clear();
        default: return fallback(url, init);
      }
    });
    const daemon = openDaemon();
    await daemon.start();
    const { remoteRevision } = daemon.current();

    Object.assign(token, { access_token: crypto.randomUUID(), expiry: '2026-01-02T00:00:00Z' });
    await daemon.refreshInventory();
    expect(clear).not.toHaveBeenCalled();
    expect(daemon.current().remoteRevision).toBe(remoteRevision);

    scope = 'drive.readonly';
    await daemon.refreshInventory();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(daemon.current().remoteRevision).toBe(remoteRevision + 1);

    token.refresh_token = crypto.randomUUID();
    clear.mockReturnValueOnce(Response.json({}, { status: 500 }));
    await daemon.refreshInventory();
    expect(clear).toHaveBeenCalledTimes(2);
    expect(daemon.current().remoteRevision).toBe(remoteRevision + 1);
    await daemon.refreshInventory();
    expect(clear).toHaveBeenCalledTimes(3);
    expect(daemon.current().remoteRevision).toBe(remoteRevision + 2);
    await daemon.stop();
  });

  it('ignores remote inventory scans begun before a config write', async () => {
    mocks.argument.mockImplementation((name) => name === '--rclone-endpoint' ? 'http://localhost:4321' : undefined);
    const fetch = fixture();
    const daemon = openDaemon();
    await daemon.start();
    const fallback = fetch.getMockImplementation()!;
    let releaseOld!: (value: Response) => void;
    let releaseNew!: (value: Response) => void;
    let started!: () => void;
    let startedNew!: () => void;
    const oldStarted = new Promise<void>((resolve) => { started = resolve; });
    const newStarted = new Promise<void>((resolve) => { startedNew = resolve; });
    const oldDump = new Promise<Response>((resolve) => { releaseOld = resolve; });
    const newDump = new Promise<Response>((resolve) => { releaseNew = resolve; });
    let delayOldDump = true;
    fetch.mockImplementation((url, init) => {
      if (new URL(String(url)).pathname !== '/config/dump') return fallback(url, init);
      if (!delayOldDump) {
        startedNew();
        return newDump;
      }
      started();
      return oldDump;
    });

    const initial = daemon.current();
    let oldSettled = false;
    const old = daemon.refresh().then((value) => { oldSettled = true; return value; });
    await oldStarted;
    delayOldDump = false;
    daemon.invalidateRemoteInventory();
    const replacement = daemon.refreshInventory();
    await newStarted;
    releaseOld(Response.json({ drive: { type: 'drive' } }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(oldSettled).toBe(false);
    expect(daemon.current().remotes).toBe(initial.remotes);
    expect(daemon.current().remoteRevision).toBe(initial.remoteRevision);

    releaseNew(Response.json({ drive: { type: 'memory' } }));
    await replacement;
    expect(await old).toBe(daemon.current());
    expect(daemon.current().remotes[0]?.type).toBe('memory');
    expect(daemon.current().remoteRevision).toBe(initial.remoteRevision + 1);
    await daemon.stop();
  });

  it.each([
    [false, 'A remote with that name already exists.'],
    [true, 'rclone config/dump returned HTTP 500.'],
  ])('keeps inventory after rejected create setup with failed config read=%s', async (readFails, message) => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    const initial = daemon.current();
    let dumps = 0;
    fetch.mockClear();
    fetch.mockImplementation((url, init) => String(url).endsWith('/config/dump') && (++dumps > 1 || readFails)
      ? Promise.resolve(Response.json({}, { status: 500 }))
      : fallback(url, init));
    const invalidate = vi.spyOn(daemon, 'invalidateRemoteInventory');
    const refreshInventory = vi.spyOn(daemon, 'refreshInventory');
    const { invoke, send } = registerDaemonIpc(daemon);

    await expect(invoke(INVOKE.createRemote, { name: 'drive', type: 'drive', parameters: {} }))
      .rejects.toThrow(message);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/config/listremotes', '/config/dump']);
    expect(invalidate).not.toHaveBeenCalled();
    expect(refreshInventory).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(daemon.current()).toBe(initial);
  });

  it.each([
    ['HTTP', false, 'rclone config/delete returned HTTP 500.'],
    ['transport', false, 'Could not reach rclone for config/delete.'],
    ['invalid response', false, 'rclone config/delete returned invalid JSON data.'],
    ['HTTP', true, 'rclone config/delete returned HTTP 500.'],
  ])('preserves a dispatched %s write error with reconciliation failure=%s', async (kind, refreshFails, message) => {
    const fetch = fixture();
    const fallback = fetch.getMockImplementation()!;
    const daemon = attachedDaemon();
    await daemon.start();
    let deleted = false;
    fetch.mockImplementation(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/delete':
          deleted = true;
          if (kind === 'transport') throw new Error('Lost response');
          if (kind === 'invalid response') return Response.json(null);
          return Response.json({}, { status: 500 });
        case '/config/listremotes': if (deleted) return Response.json({ remotes: [] }); break;
        case '/config/dump': if (deleted) return Response.json({}); break;
      }
      return fallback(url, init);
    });
    const call = vi.spyOn(daemon.client(), 'call');
    const invalidate = vi.spyOn(daemon, 'invalidateRemoteInventory');
    const refreshInventory = vi.spyOn(daemon, 'refreshInventory');
    if (refreshFails) refreshInventory.mockRejectedValueOnce(new Error('Inventory refresh failed'));
    const { invoke, send } = registerDaemonIpc(daemon);

    const result = invoke(INVOKE.deleteRemote, 'drive');
    await expect(result).rejects.toThrow(message);
    const writeIndex = call.mock.calls.findIndex(([method]) => method === 'config/delete');
    const writeError: unknown = await call.mock.results[writeIndex]!.value.catch((error: unknown) => error);
    await expect(result).rejects.toBe(writeError);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(refreshInventory).toHaveBeenCalledTimes(1);
    if (!refreshFails) {
      expect(daemon.current().remotes).toEqual([]);
      expect(send).toHaveBeenCalledExactlyOnceWith(daemon.current());
    }
  });
});
