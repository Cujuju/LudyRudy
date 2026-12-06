import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_CLOBBER, RcloneClient, RcloneTimeoutError, RcloneUnavailableError } from './rcloneClient';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const IDLE_STATS = {
  bytes: 0, totalBytes: 0, speed: 0, eta: null, transfers: 0, totalTransfers: 0, checks: 0, errors: 0,
};
const JOB_SUBMITTED = { jobid: 12, executeId: 'daemon' };
const JOB_SUCCEEDED = { executeId: JOB_SUBMITTED.executeId, finished: true, success: true };

describe('RcloneClient', () => {
  it('posts JSON with Basic auth and preserves the endpoint prefix', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    const auth = ['test-user', crypto.randomUUID()].join(':');
    const client = new RcloneClient('http://localhost:5572/rc-prefix', auth);
    await expect(client.call('rc/noop', { ok: true })).resolves.toEqual({ ok: true });
    const [url, opts] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:5572/rc-prefix/rc/noop');
    expect(opts).toMatchObject({ method: 'POST', body: '{"ok":true}', redirect: 'error' });
    expect(new Headers(opts?.headers).get('Authorization')).toBe(`Basic ${Buffer.from(auth).toString('base64')}`);
  });

  it.each(['http://192.0.2.1', 'http://127.example.test'])('rejects authenticated plaintext at %s', (endpoint) => {
    const credentials = ['review', crypto.randomUUID()].join(':');
    expect(() => new RcloneClient(endpoint, credentials)).toThrow('Use HTTPS');
    expect(() => new RcloneClient(endpoint)).not.toThrow();
  });

  it.each(['http://localhost', 'http://127.0.0.1', 'http://[::1]', 'https://daemon.example.test'])('accepts authenticated endpoint %s', (endpoint) => {
    const credentials = ['review', crypto.randomUUID()].join(':');
    expect(() => new RcloneClient(endpoint, credentials)).not.toThrow();
  });

  it('keeps secret config keys in the main process and identifies crypt target and defaults', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ remotes: ['vault', 'drive', 'drive-empty', 'drive-custom', 'drive-service-file', 'drive-service-credentials', 'drive-env'] }))
      .mockResolvedValueOnce(Response.json({
        vault: { type: 'crypt', remote: 'drive:private', password: crypto.randomUUID() },
        drive: { type: 'drive' },
        'drive-empty': { type: 'drive', client_id: '' },
        'drive-custom': { type: 'drive', client_id: 'x' },
        'drive-service-file': { type: 'drive', service_account_file: 'account.json' },
        'drive-service-credentials': { type: 'drive', service_account_credentials: '{}' },
        'drive-env': { type: 'drive', env_auth: 'true' },
      })));
    const client = new RcloneClient('http://localhost:5572');
    const [vault, ...drives] = await client.listRemotes();
    expect(vault).toEqual({
      name: 'vault', source: 'file', type: 'crypt', isCrypt: true, targetRemote: 'drive', targetPath: 'private',
      filenameEncryption: 'standard', directoryNameEncryption: true, usesSharedClient: false,
      config: { type: 'crypt', remote: 'drive:private' },
    });
    expect(drives.map(({ name, usesSharedClient, config }) => ({ name, usesSharedClient, config }))).toEqual([
      { name: 'drive', usesSharedClient: true, config: { type: 'drive' } },
      { name: 'drive-empty', usesSharedClient: true, config: { type: 'drive' } },
      { name: 'drive-custom', usesSharedClient: false, config: { type: 'drive' } },
      { name: 'drive-service-file', usesSharedClient: false, config: { type: 'drive' } },
      { name: 'drive-service-credentials', usesSharedClient: false, config: { type: 'drive' } },
      { name: 'drive-env', usesSharedClient: false, config: { type: 'drive' } },
    ]);
  });

  it('reports HTTP and malformed JSON failures', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(Response.json([])));
    const client = new RcloneClient('http://localhost:5572');
    await expect(client.call('core/version')).rejects.toMatchObject({ status: 401 });
    await expect(client.call('core/version')).rejects.toThrow('invalid JSON data');
    expect(() => new RcloneClient('file:///tmp/rclone')).toThrow('HTTP(S)');
  });

  it('cancels the in-flight list fetch when the caller aborts', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const listing = new RcloneClient('http://localhost:5572').list('drive', '', false, controller.signal);
    const signal = fetch.mock.calls[0]![1]!.signal!;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
    await expect(listing).rejects.toThrow('rclone operations/list was cancelled.');
  });

  it('uses the local RPC timeout for each file mutation exchange', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ version: 'v1.76.0' }))
      .mockResolvedValueOnce(Response.json({ item: null }))
      .mockResolvedValueOnce(Response.json({ list: [] }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ mountPoint: '/mnt/gdrive' }))
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(Response.json(JOB_SUCCEEDED)));
    const client = new RcloneClient('http://localhost:5572');
    try {
      await client.call('core/version');
      await client.call('operations/stat', { fs: 'gdrive:', remote: '' });
      await client.call('operations/list', { fs: 'gdrive:', remote: '' });
      await client.call('operations/about', { fs: 'gdrive:' });
      await client.call('mount/mount', { fs: 'gdrive:', mountPoint: '/mnt/gdrive' });
      await client.call('operations/copyfile', { srcFs: 'gdrive:', srcRemote: 'a', dstFs: 'gdrive:', dstRemote: 'b' });
      expect(timeoutSpy.mock.calls.map(([ms]) => ms)).toEqual([5_000, 30_000, 30_000, 30_000, 60_000, 5_000, 5_000]);
    } finally {
      timeoutSpy.mockRestore();
    }
  });
});

describe('file mutation jobs', () => {
  const client = new RcloneClient('http://localhost:5572');
  const purge = { fs: 'drive:', remote: 'folder' };

  it('waits for a single purge job across a transient status failure', async () => {
    vi.useFakeTimers();
    let resolve!: (response: Response) => void;
    const completion = new Promise<Response>((done) => { resolve = done; });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(Response.json({ ...JOB_SUCCEEDED, finished: false, success: false }))
      .mockRejectedValueOnce(new TypeError('connection closed'))
      .mockReturnValueOnce(completion);
    vi.stubGlobal('fetch', fetch);
    const settled = vi.fn();
    const result = client.call('operations/purge', purge);
    void result.then(settled, settled);
    const requests = () => fetch.mock.calls.map(([url, request]) => [new URL(String(url)).pathname, JSON.parse(String(request?.body))]);

    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersToNextTimerAsync();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersToNextTimerAsync();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(settled).not.toHaveBeenCalled();
    resolve(Response.json({ ...JOB_SUCCEEDED, output: { purged: true } }));
    await expect(result).resolves.toEqual({ purged: true });
    expect(requests()).toEqual([
      ['/operations/purge', { ...purge, _async: true }],
      ...Array.from({ length: 3 }, () => ['/job/status', { jobid: JOB_SUBMITTED.jobid }]),
    ]);
  });

  it('retries a gateway failure while polling the same job', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json(JOB_SUCCEEDED));
    vi.stubGlobal('fetch', fetch);
    const result = client.call('operations/purge', purge);

    await Promise.all([expect(result).resolves.toEqual({}), vi.runAllTimersAsync()]);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/operations/purge', '/job/status', '/job/status',
    ]);
  });

  it('reports an unknown outcome after a 503 on submission', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await expect(client.call('operations/purge', purge)).rejects.toBeInstanceOf(RcloneUnavailableError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('reports an unknown outcome after the status outage grace period', async () => {
    vi.useFakeTimers();
    const graceMs = 30_000;
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockRejectedValue(new TypeError('connection closed'));
    vi.stubGlobal('fetch', fetch);
    const settled = vi.fn();
    void client.call('operations/purge', purge).then(settled, settled);

    await vi.advanceTimersByTimeAsync(graceMs - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: 'Could not confirm whether rclone operations/purge completed. The job result is unavailable.',
    }));
    expect(settled.mock.calls[0]?.[0]).toBeInstanceOf(RcloneUnavailableError);
    expect(fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/operations/purge')).toHaveLength(1);
  });

  it('reports an unknown outcome when the job ID belongs to another daemon session', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(Response.json({ ...JOB_SUCCEEDED, id: JOB_SUBMITTED.jobid, executeId: 'replacement' })));
    await expect(client.call('operations/purge', purge)).rejects.toBeInstanceOf(RcloneUnavailableError);
  });
});

describe('remote config projection', () => {
  function inventoryWith(command: (body: unknown) => Response,
    shared: Record<string, string> = { type: 'crypt', remote: 'filer:private' }, sharedName = 'shared',
  ) {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/config/listremotes': return Response.json({ remotes: ['filer', 'envr', sharedName] });
        case '/config/dump': return Response.json({ filer: { type: 'drive' }, [sharedName]: shared });
        case '/core/command': return command(JSON.parse(String(init?.body)));
        default: throw new Error('Unexpected request.');
      }
    }));
    return new RcloneClient('http://localhost:5572');
  }

  it('matches environment overrides by normalized remote name', async () => {
    const command = () => Response.json({ error: false, result: '[{"name":"mixed-remote","type":"memory"},{"name":"mixed_remote","type":"local"}]' });
    const remotes = await inventoryWith(command, { type: 'drive' }, 'Mixed-Remote').listRemotes();
    expect(remotes[2]).toMatchObject({ name: 'Mixed-Remote', source: 'environment', type: 'memory' });
  });

  it('keeps inherited Drive identity settings for environment remotes', async () => {
    const command = () => Response.json({ error: false, result: '[{"name":"shared","type":"drive"}]' });
    const shared = { type: 'drive', root_folder_id: 'appDataFolder', resource_key: 'test-key' };
    const { configs } = await inventoryWith(command, shared).remoteInventory();
    expect(configs.get('shared')).toMatchObject({ appDataRoot: true, hasResourceKey: true });
  });

  it('resolves environment remote types once per client and ignores shadowed file settings', async () => {
    const command = vi.fn(() => Response.json({ error: false, result: JSON.stringify([
      { name: 'envr', type: 'local', source: 'environment' },
      { name: 'shared', type: 'memory', source: 'environment' },
    ]) }));
    const client = inventoryWith(command);
    const [inventory, concurrent] = await Promise.all([client.remoteInventory(), client.remoteInventory()]);
    expect(inventory.remotes).toMatchObject([
      { name: 'filer', source: 'file', type: 'drive' },
      { name: 'envr', source: 'environment', type: 'local' },
      { name: 'shared', source: 'environment', type: 'memory', isCrypt: false, targetRemote: null },
    ]);
    expect(inventory.remotes[2]?.config).toEqual({ type: 'memory' });
    expect(concurrent).toEqual(inventory);
    expect(command).toHaveBeenCalledExactlyOnceWith({ command: 'listremotes', arg: ['--json', '--config='] });
  });

  it('classifies a shadowed remote from combined output with debug logs', async () => {
    const result = [
      '2026/12/02 10:00:00 DEBUG : Starting listremotes',
      '[', '  {"name":"shared","type":"memory","source":"environment"}', ']',
      '2026/12/02 10:00:00 DEBUG : Finished listremotes',
    ].join('\n');
    const client = inventoryWith(() => Response.json({ error: false, result }));
    const remotes = await client.listRemotes();
    expect(remotes[2]).toMatchObject({ name: 'shared', source: 'environment', type: 'memory' });
  });

  it('retries environment discovery after the command fails', async () => {
    const command = vi.fn(() => Response.json({ error: false, result: '[{"name":"envr","type":"local"}]' }))
      .mockImplementationOnce(() => Response.json({ error: true, result: 'listremotes failed' }));
    const client = inventoryWith(command);
    const inventory = await client.remoteInventory();
    expect(inventory.remotes[1]).toMatchObject({ name: 'envr', source: 'environment', type: 'unknown', config: {} });
    expect((await client.listRemotes())[1]).toMatchObject({ name: 'envr', source: 'environment', type: 'local' });
  });

  it('fingerprints inherited file settings for environment remotes', async () => {
    const shared = { type: 'alias', remote: 'filer:private' };
    const client = inventoryWith(() => Response.json({ error: false, result: '[{"name":"shared","type":"alias"}]' }), shared);
    const before = await client.remoteInventory();
    shared.remote = 'filer:archive';
    const after = await client.remoteInventory();
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(after.configs.get('shared')?.fingerprint).not.toBe(before.configs.get('shared')?.fingerprint);
  });

  it('reports unknown encryption settings for environment crypt remotes', async () => {
    const client = inventoryWith(() => Response.json({ error: false, result: '[{"name":"envr","type":"crypt"}]' }));
    const remotes = await client.listRemotes();
    expect(remotes[1]).toMatchObject({ isCrypt: true, filenameEncryption: null, directoryNameEncryption: null });
  });

  it('keeps inline backend overrides out of IPC data', async () => {
    const secret = crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ remotes: ['vault'] }))
      .mockResolvedValueOnce(Response.json({ vault: { type: 'crypt', remote: `:s3,secret_access_key=${secret}:private` } })));
    const client = new RcloneClient('http://localhost:5572');
    const [vault] = await client.listRemotes();
    expect(vault).toMatchObject({ targetRemote: ':s3', targetPath: null, config: { remote: ':s3' } });
    expect(JSON.stringify(vault)).not.toContain(secret);
  });
});

describe('expanded RC transport', () => {
  it('posts optional options, filters, and job identifiers using the RC wire format', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementation(async () => Response.json({}))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ mountPoint: '/mnt/vault' }))
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(Response.json(JOB_SUCCEEDED))
      .mockResolvedValueOnce(Response.json({ jobid: 12 }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ list: [] }))
      .mockResolvedValueOnce(Response.json({ list: [] }));
    vi.stubGlobal('fetch', fetch);
    const client = new RcloneClient('http://localhost:5572');
    await client.call('config/update', { name: 'vault', parameters: { directory_name_encryption: true }, opt: { obscure: true } });
    await client.call('mount/mount', { fs: 'vault:', mountPoint: '/mnt/vault', mountType: 'mount', vfsOpt: { CacheMode: 'writes', ReadOnly: false } });
    await client.call('operations/copyfile', { srcFs: 'vault:', srcRemote: 'a', dstFs: 'drive:', dstRemote: 'b' });
    await client.call('sync/sync', {
      srcFs: 'vault:', dstFs: 'drive:', _async: true, _config: { DryRun: true }, _filter: { ExcludeRule: ['*.tmp'] },
    });
    await client.call('job/stop', { jobid: 12 });
    await client.call('core/quit');
    await client.list('s3', 'photos');
    await client.list('vault', 'photos', true);
    expect(fetch.mock.calls.map(([url, request]) => [new URL(String(url)).pathname, JSON.parse(String(request?.body))])).toEqual([
      ['/config/update', { name: 'vault', parameters: { directory_name_encryption: true }, opt: { obscure: true } }],
      ['/mount/mount', { fs: 'vault:', mountPoint: '/mnt/vault', mountType: 'mount', vfsOpt: { CacheMode: 'writes', ReadOnly: false } }],
      ['/operations/copyfile', { srcFs: 'vault:', srcRemote: 'a', dstFs: 'drive:', dstRemote: 'b', _async: true }],
      ['/job/status', { jobid: JOB_SUBMITTED.jobid }],
      ['/sync/sync', { srcFs: 'vault:', dstFs: 'drive:', _async: true, _config: { DryRun: true }, _filter: { ExcludeRule: ['*.tmp'] } }],
      ['/job/stop', { jobid: 12 }],
      ['/core/quit', {}],
      ['/operations/list', { fs: 's3:', remote: 'photos', _config: { UseServerModTime: true } }],
      ['/operations/list', { fs: 'vault:', remote: 'photos', _config: { UseServerModTime: true }, opt: { showEncrypted: true } }],
    ]);
  });

  it('reads transfer stats independently of upload and download limits', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(IDLE_STATS))
      .mockResolvedValueOnce(Response.json({ rate: '5Mi:off', bytesPerSecondTx: 5 * 1024 ** 2, bytesPerSecondRx: -1 }));
    vi.stubGlobal('fetch', fetch);
    const client = new RcloneClient('http://localhost:5572');
    await expect(client.stats()).resolves.toMatchObject(IDLE_STATS);
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(client.bandwidthLimit()).resolves.toEqual({ bwLimit: '5Mi:off', bwLimitTx: 5 * 1024 ** 2, bwLimitRx: -1 });
  });

  it('matches local history to the most specific current mount on the daemon host', async () => {
    const record = { name: 'clip.bin', size: 10, bytes: 10, checked: false, started_at: '', completed_at: '' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ transferred: [
      { ...record, srcFs: '//?/R:/photos/sub', dstFs: 'drive:archive' },
      { ...record, srcFs: 'r:/photos-old' }, record,
    ] })));
    const mount = (mountPoint: string) => ({
      id: mountPoint, profileId: null, mountPoint, fs: 'drive:', mountedOn: null, status: 'mounted' as const,
    });
    const result = await new RcloneClient('http://localhost:5572').transferred('win32', [mount('R:'), mount('R:/Photos')]);
    expect(result).toMatchObject([
      { source: { currentMount: 'R:/Photos' }, destination: { target: { remote: 'drive', path: 'archive' } } },
      { source: { currentMount: 'R:' }, destination: null }, { source: null, destination: null },
    ]);
  });

  it('omits transfer engine errors and inline FS parameters from projections', async () => {
    const secret = crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ transferred: [{
        name: 'file.txt', size: 10, bytes: 0, checked: false, error: secret, srcFs: `:s3,token=${secret}:.`, dstFs: 'vault:archive',
        started_at: '2026-11-20T18:45:00Z', completed_at: '2026-11-20T18:45:00Z',
      }] }))
      .mockResolvedValueOnce(Response.json({ mountPoints: [{ Fs: `:s3,token=${secret}:.`, MountPoint: '/mnt/s3' }] }))
      .mockResolvedValueOnce(Response.json({
        bytes: 10, totalBytes: 10, speed: 5, eta: 1, transfers: 0, totalTransfers: 1, checks: 0, errors: 0,
        transferring: [{ name: 'clip.bin', bytes: 5, size: 10, speed: 5, eta: 1, srcFs: `:s3,token=${secret}:dir`, dstFs: 'vault:media' }],
      })));
    const client = new RcloneClient('http://localhost:5572');
    const data = [await client.transferred(), await client.mounts(), await client.stats()];
    expect(data).toMatchObject([[{ name: 'file.txt', failed: true, source: { display: ':s3', target: null }, destination: { target: { remote: 'vault', path: 'archive' } } }], [{ fs: ':s3' }], {
      transferring: [{ name: 'clip.bin', srcFs: ':s3', dstFs: 'vault:media' }],
    }]);
    expect(JSON.stringify(data)).not.toContain(secret);
  });
});

describe('RC response schemas', () => {
  const client = new RcloneClient('http://localhost:5572');
  const mount = () => client.call('mount/mount', { fs: 'drive:', mountPoint: '/mnt/drive' });

  it.each(['timeout', 'session abort'])('ends a managed mount request on %s', async (reason) => {
    const session = new AbortController();
    const timeout = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal);
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    })));
    try {
      const request = client.callWithSignal('mount/mount', session.signal, { fs: 'drive:', mountPoint: '/mnt/drive' });
      if (reason === 'timeout') {
        timeout.abort();
        await expect(request).rejects.toBeInstanceOf(RcloneTimeoutError);
      } else {
        session.abort();
        await expect(request).rejects.toThrow('rclone mount/mount was cancelled.');
      }
    } finally { timeoutSpy.mockRestore(); }
  });

  it.each([
    ['core/transferred', { transferred: {} }, () => client.transferred()],
    ['core/stats', { bytes: 0 }, () => client.call('core/stats')],
    ['core/stats', { ...IDLE_STATS, transferring: [{ name: 'file', size: 23, bytes: null }] }, () => client.call('core/stats')],
    ['config/dump', { drive: { type: ['drive'] } }, () => client.call('config/dump')],
    ['config/providers', { providers: [{ Name: 'drive', Prefix: 'drive', Description: 'Drive', Options: {} }] },
      () => client.call('config/providers')],
    ['mount/listmounts', { mountPoints: [{ MountPoint: '/mnt/drive' }] }, () => client.mounts()],
    ['mount/mount', { mountPoint: null }, mount],
    ['mount/mount', { mountPoint: '' }, mount],
    ['operations/list', { list: [{ Path: 'file', Name: 'file', Size: 23 }] }, () => client.list('drive', '')],
    ['operations/stat', {}, () => client.requireMissingDestination({ fs: 'drive:', remote: 'file' })],
    ['operations/stat', { item: false }, () => client.stat('drive', 'file')],
    ['operations/about', { total: '100' }, () => client.quota('drive')],
    ['job/list', { jobids: ['12'] }, () => client.call('job/list')],
    ['job/status', { finished: true, success: 'true' }, () => client.call('job/status', { jobid: 12 })],
  ])('rejects malformed %s data without exposing raw content', async (method, body, request) => {
    const privateValue = crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ ...body, privateValue })));
    await expect(request()).rejects.toMatchObject({ message: `rclone ${method} returned an invalid response.` });
  });

  it('accepts explicit null results and unreported quota fields', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ item: null }))
      .mockResolvedValueOnce(Response.json({ list: [] }))
      .mockResolvedValueOnce(Response.json({ list: null }))
      .mockResolvedValueOnce(Response.json({ transferred: null }))
      .mockResolvedValueOnce(Response.json({ used: 42, free: null })));
    await expect(client.requireMissingDestination({ fs: 'drive:', remote: 'file' })).resolves.toBeUndefined();
    await expect(client.list('drive', '')).resolves.toEqual([]);
    await expect(client.transferred()).resolves.toEqual([]);
    await expect(client.quota('drive')).resolves.toEqual({ total: null, used: 42, free: null, trashed: null, other: null });
  });

  it('maps filesystem features and defaults unreported fields', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({
        Root: 'share', Features: { CaseInsensitive: true, BucketBased: true, BucketBasedRootOK: true },
      })));
    await expect(client.fsFeatures('drive')).resolves.toEqual({
      caseInsensitive: false, bucketBased: false, bucketBasedRootOk: false, root: '',
    });
    await expect(client.fsFeatures('drive')).resolves.toEqual({
      caseInsensitive: true, bucketBased: true, bucketBasedRootOk: true, root: 'share',
    });
  });

  it('accepts transfers whose byte progress is not available yet', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ ...IDLE_STATS, transferring: [{ name: 'file', size: 23 }] })));
    await expect(client.stats()).resolves.toMatchObject({
      transferring: [{ name: 'file', size: 23, bytes: 0, speed: 0, eta: null }],
    });
  });
});

describe('RC failure diagnostics', () => {
  const client = new RcloneClient('http://localhost:5572');
  const mount = () => client.call('mount/mount', { fs: 'drive:', mountPoint: '/mnt/drive' });

  it.each([401, 403])('offers RC access guidance on HTTP %s', async (status) => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status })));
    await expect(mount()).rejects.toMatchObject({
      status, transient: false, message: 'Check the rclone RC credentials and permissions.',
    });
  });

  it('classifies known mount failures and keeps unknown output private', async () => {
    const privateValue = crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({
        error: 'mount option specified is not registered, or is invalid', input: { credential: privateValue },
      }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ error: `unrecognized backend error: ${privateValue}` }, { status: 500 })));
    await expect(mount()).rejects.toMatchObject({
      status: 500, transient: false, message: 'Choose a mount type supported by the daemon.',
    });
    await expect(mount()).rejects.toMatchObject({ status: 500, transient: false, message: 'rclone mount/mount returned HTTP 500.' });
  });

  it.each([
    [500, 'lookup example.invalid: no such host', true], [500, 'DNS lookup timed out', true],
    [500, 'lookup drive.example: This is usually a temporary error during hostname resolution and means that the local server did not receive a response from an authoritative server.', true],
    [500, 'lookup drive.example: WSATRY_AGAIN', true],
    [500, 'connectex: network is unreachable', true], [500, 'tls handshake timeout', true],
    [408, '', true], [429, '', true], [502, '', true], [503, '', true], [504, '', true],
    [503, 'googleapi: Error 403: connection reset', false], [500, 'invalid_grant: i/o timeout', false],
    [503, "didn't find section in config file (drive)", false], [503, 'invalid mount type', false],
    [503, 'object not found', false], [503, 'directory not found', false], [503, 'file does not exist', false],
  ])('classifies mount HTTP %s (%s) as transient=%s without exposing error text', async (status, error, transient) => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ error }, { status })));
    await expect(mount()).rejects.toMatchObject({ status, transient });
    await expect(client.call('mount/types')).rejects.toMatchObject({ transient: false });
  });

  it('preserves no-clobber diagnostics for known collisions only', async () => {
    const failure = { ...JOB_SUCCEEDED, success: false, error: 'immutable file modified' };
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(Response.json(failure))
      .mockResolvedValueOnce(Response.json(JOB_SUBMITTED))
      .mockResolvedValueOnce(Response.json(failure)));
    const move = { srcFs: 'drive:', srcRemote: 'file', dstFs: 'drive:', dstRemote: 'other' };
    await expect(client.call('operations/movefile', { ...move, _config: NO_CLOBBER })).rejects.toMatchObject({
      status: 500, message: 'The destination already exists.',
    });
    await expect(client.call('operations/movefile', move)).rejects.toMatchObject({
      status: 500, message: 'rclone operations/movefile returned HTTP 500.',
    });
  });

  it('cancels an oversized error body and retains the generic HTTP error', async () => {
    const cancel = vi.fn();
    const oversized = new TextEncoder().encode(JSON.stringify({
      error: 'mount option specified is not registered, or is invalid',
      input: 'x'.repeat(64 * 1024),
    }));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(oversized); },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(stream, { status: 500, headers: { 'content-type': 'application/json' } }),
    ));
    await expect(mount()).rejects.toMatchObject({ status: 500, message: 'rclone mount/mount returned HTTP 500.' });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('VFS refresh results', () => {
  const client = new RcloneClient('http://localhost:5572');
  it('requests the root without a directory parameter', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ result: { '': 'OK' } }));
    vi.stubGlobal('fetch', fetch);
    await expect(client.refreshVfs('drive:', '', false)).resolves.toBeUndefined();
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toEqual({ fs: 'drive:', recursive: 'false' });
  });

  it.each([
    [{ result: { missing: 'file does not exist' } }, 'The path was not found.'],
    [{ result: { other: 'OK' } }, 'rclone could not refresh the mount cache.'],
    [{ result: { missing: crypto.randomUUID() } }, 'rclone could not refresh the mount cache.'],
    [{ result: { missing: true } }, 'rclone vfs/refresh returned an invalid response.'],
  ])('checks the exact requested directory result', async (body, message) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body));
    vi.stubGlobal('fetch', fetch);
    await expect(client.refreshVfs('drive:', 'missing', false)).rejects.toMatchObject({ message });
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toEqual({ fs: 'drive:', dir: 'missing', recursive: 'false' });
  });
});
