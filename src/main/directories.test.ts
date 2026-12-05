import { afterEach, assert, expect, it, vi } from 'vitest';
import { openDirectories } from './directories';
import { RcloneClient, type RcFile } from './rcloneClient';
import type { RcItem } from './rcloneResponses';
import { openDaemon, type RcloneSupervisor } from './rcloneSupervisor';

const root = { remote: 'cloud', path: '' };
const docs = { ...root, path: 'Docs', id: 'docs-id' };
const fsFor = (id: string) => ({
  _name: root.remote, root_folder_id: id, shared_with_me: 'false', starred_only: 'false',
});
const folder = (name: string, ID: string): RcItem => ({ Name: name, Path: name, ID, Size: -1, IsDir: true });
const docsListing = () => Response.json({ list: [folder(docs.path, docs.id)] });
const fsInfo = (Name = root.remote) => Response.json({ Name });
const fsInfoRequest = ['/operations/fsinfo', { fs: 'cloud:' }];
const sessionRequest = ['/job/list', {}];

vi.mock('./paths', () => ({ argument: () => undefined, resolveRclone: () => ({ binaryPath: null, binarySource: null }) }));
vi.mock('./prereqs', () => ({ mountBackend: () => ({ available: false }) }));
vi.mock('./settingsStore', () => ({ getSettings: () => ({ daemon: { endpoint: 'http://localhost:5572' }, mounts: [] }) }));

afterEach(() => vi.unstubAllGlobals());

function fakeRc(type = 'drive') {
  const rc = new RcloneClient('http://localhost:5572');
  const fetch = vi.fn<typeof globalThis.fetch>();
  const sessionId = 'session-a';
  const session = { executeId: sessionId };
  const allFetch = vi.fn<typeof globalThis.fetch>(async (url, options) => new URL(String(url)).pathname === '/job/list'
    ? Response.json({ jobids: [], executeId: session.executeId }) : fetch(url, options));
  vi.stubGlobal('fetch', allFetch);
  const config = { fingerprint: 'fixture', appDataRoot: false, hasResourceKey: false };
  const daemon = {
    current: () => ({ daemon: { state: 'running', hostPlatform: 'linux', pid: 1, sessionId },
      remotes: [{ name: root.remote, type, isCrypt: type === 'crypt' }] }),
    forRemote: () => rc,
    isCurrentClient: (client: RcloneClient) => client === rc,
    remoteInventoryEpoch: () => 0,
    remoteConfigIdentity: () => config,
  } as unknown as RcloneSupervisor;
  const requests = (mock = fetch) => mock.mock.calls.map(([url, options]) => [
    new URL(String(url)).pathname, JSON.parse(String(options?.body)) as unknown,
  ]);
  return { directories: openDirectories(daemon), fetch, requests, allRequests: () => requests(allFetch), session };
}

async function attachedRc(config: Record<string, string> = {}, fsName = root.remote) {
  const { fetch, requests, allRequests, session } = fakeRc();
  const inventory: Record<string, Record<string, string>> = { [root.remote]: { type: 'drive', ...config } };
  fetch.mockImplementation(async (url, options) => {
    switch (new URL(String(url)).pathname) {
      case '/core/version': return Response.json({ version: 'v1.76.0', os: 'linux' });
      case '/core/pid': return Response.json({ pid: 1 });
      case '/config/listremotes': return Response.json({ remotes: Object.keys(inventory) });
      case '/config/dump': return Response.json(inventory);
      case '/mount/listmounts': return Response.json({ mountPoints: [] });
      case '/operations/fsinfo': return fsInfo(fsName);
      case '/operations/list': {
        const { fs } = JSON.parse(String(options?.body)) as RcFile;
        const name = typeof fs === 'string' && inventory.extra ? 'Replacement' : 'Original';
        return Response.json({ list: [folder(name, 'child-id')] });
      }
      default: return Response.json({}, { status: 501 });
    }
  });
  const daemon = openDaemon();
  await daemon.start();
  return { directories: openDirectories(daemon), fetch, requests, allRequests, daemon, inventory, session };
}

const listRequest = (fs: unknown, remote: string, showEncrypted = false) => [
  '/operations/list', { fs, remote, _config: { UseServerModTime: true }, ...(showEncrypted ? { opt: { showEncrypted } } : {}) },
];

it('lists issued Drive folder IDs and rebases paths under the display path', async () => {
  const { directories, fetch, requests } = fakeRc();
  fetch.mockResolvedValueOnce(docsListing()).mockResolvedValueOnce(fsInfo()).mockResolvedValueOnce(Response.json({ list: [
    folder('Nested', 'nested-id'), { Name: 'report.txt', Path: 'report.txt', Size: 3, IsDir: false },
  ] }));

  await directories.browse(root);
  expect(await directories.browse(docs)).toMatchObject([
    { path: 'Docs/Nested', id: 'nested-id' }, { path: 'Docs/report.txt' },
  ]);
  expect(requests()).toEqual([listRequest('cloud:', ''), fsInfoRequest, listRequest(fsFor(docs.id), '')]);
});

it.each(['succeeds', 'rejects'])('retires Drive folder IDs after daemon restart when the pinned listing %s', async (result) => {
  const { directories, fetch, allRequests, session } = await attachedRc();
  fetch.mockResolvedValueOnce(docsListing());
  await directories.browse(root);
  session.executeId = 'session-b';
  if (result === 'rejects') fetch.mockResolvedValueOnce(Response.json({ error: 'backend unavailable' }, { status: 500 }));
  const start = allRequests().length;

  expect(await directories.browse(docs)).toMatchObject([{ path: 'Original' }]);
  expect(allRequests().slice(start)).toEqual([listRequest(fsFor(docs.id), ''), sessionRequest, listRequest('cloud:', docs.path)]);

  fetch.mockResolvedValueOnce(docsListing());
  await directories.browse(root);
  await directories.browse(docs);
  expect(allRequests().slice(start + 3)).toEqual([listRequest('cloud:', ''), listRequest('cloud:', docs.path)]);
});

it('uses the path when the daemon restarts between the listing and pinning probe', async () => {
  const { directories, fetch, requests, session } = await attachedRc();
  fetch.mockImplementationOnce(async () => {
    session.executeId = 'session-b';
    return docsListing();
  });
  await directories.browse(root);
  await directories.browse(docs);
  expect(requests().at(-1)).toEqual(listRequest('cloud:', docs.path));
});

it('returns the pinned listing after one session check when the daemon session is unchanged', async () => {
  const { directories, fetch, allRequests } = await attachedRc();
  fetch.mockResolvedValueOnce(docsListing());
  await directories.browse(root);
  const start = allRequests().length;

  expect(await directories.browse(docs)).toMatchObject([{ path: 'Docs/Original' }]);
  expect(allRequests().slice(start)).toEqual([listRequest(fsFor(docs.id), ''), sessionRequest]);
});

it.each([
  { fsName: 'cloud{abc12}', fs: 'cloud:', path: 'Original' },
  { fsName: 'cloud', fs: fsFor('child-id'), path: '' },
])('probes Drive once and addresses the listed folder using the Fs for $fsName', async ({ fsName, fs, path }) => {
  const { directories, fetch, requests } = await attachedRc({}, fsName);
  fetch.mockClear();

  const [child] = await directories.browse(root);
  assert(child);
  await directories.browse({ remote: root.remote, path: child.path, id: child.id });

  expect(requests()).toEqual([listRequest('cloud:', ''), fsInfoRequest, listRequest(fs, path)]);
});

it.each([
  { type: 'drive', issueId: false },
  { type: 'onedrive', issueId: true },
  { type: 'crypt', issueId: true },
])('uses the path Fs for $type with previously listed ID $issueId', async ({ type, issueId }) => {
  const { directories, fetch, requests } = fakeRc(type);
  if (issueId) {
    fetch.mockResolvedValueOnce(docsListing());
    await directories.browse(root);
  }
  fetch.mockResolvedValueOnce(Response.json({ list: [] }));
  await directories.browse(docs);
  expect(requests().at(-1)).toEqual(listRequest('cloud:', docs.path, type === 'crypt'));
});

it.each([
  { option: 'root_folder_id', value: 'appDataFolder' },
  { option: 'resource_key', value: crypto.randomUUID() },
])('uses the path Fs for Drive with $option', async ({ option, value }) => {
  const { directories, fetch, requests } = await attachedRc({ [option]: value });
  fetch.mockResolvedValueOnce(docsListing());
  await directories.browse(root);
  await directories.browse(docs);
  expect(requests().at(-1)).toEqual(listRequest('cloud:', docs.path));
});

it('keeps the issued folder ID when adding an unrelated remote', async () => {
  const { directories, fetch, daemon, inventory } = await attachedRc();
  fetch.mockResolvedValueOnce(docsListing());
  await directories.browse(root);
  await directories.browse(docs);
  inventory.extra = { type: 'memory' };
  await daemon.refreshInventory();
  expect(await directories.browse(docs)).toMatchObject([{ path: 'Docs/Original' }]);
});

const report = { parent: root, name: 'report.pdf', id: 'selected-id' };
const reportFile = (ID: string): RcItem => ({ Name: report.name, Path: report.name, ID, Size: 1, IsDir: false });

it.each([
  { files: [reportFile('another-id'), reportFile(report.id)],
    error: 'More than one file named report.pdf. Rename one in the provider and try again.' },
  { files: [reportFile('another-id')], error: 'This file changed on the remote. Refresh and try again.' },
])('refuses a Drive file delete when the live listing yields $error', async ({ files, error }) => {
  const { directories, fetch, requests } = fakeRc();
  fetch.mockImplementation(async (url) => Response.json(new URL(String(url)).pathname === '/operations/list' ? { list: files } : {}));

  await expect(directories.deleteFile(report)).rejects.toThrow(error);
  expect(requests()).toEqual([listRequest('cloud:', '')]);
});

it('deletes a Drive file when its live ID matches the selection', async () => {
  const { directories, fetch, requests } = fakeRc();
  fetch.mockImplementation(async (url) => Response.json(new URL(String(url)).pathname === '/operations/list'
    ? { list: [folder(report.name, 'folder-id'), reportFile(report.id)] } : {}));

  await directories.deleteFile(report);
  expect(requests()).toEqual([listRequest('cloud:', ''), ['/operations/deletefile', { fs: 'cloud:', remote: report.name }]]);
});

const googleDocSibling = (name: string, id: string) => Response.json({ list: [
  { Name: 'Report', Path: 'Report', ID: 'doc-id', Size: -1, IsDir: false, MimeType: 'application/vnd.google-apps.document' },
  { Name: name, Path: name, ID: id, Size: 1, IsDir: false },
] });

it('refuses to delete a Drive file that can resolve to a native Google Doc', async () => {
  const { directories, fetch, requests } = fakeRc();
  const entry = { parent: root, name: 'Report.docx', id: 'file-id' };
  fetch.mockResolvedValueOnce(googleDocSibling(entry.name, entry.id)).mockResolvedValueOnce(Response.json({}));

  await expect(directories.deleteFile(entry))
    .rejects.toThrow('Report.docx can resolve to the Google Docs file Report. Rename one in the provider and try again.');
  expect(requests()).toEqual([listRequest('cloud:', '')]);
});

it('deletes a Drive file with a different stem from a native Google Doc', async () => {
  const { directories, fetch, requests } = fakeRc();
  const entry = { parent: root, name: 'Reports.docx', id: 'file-id' };
  fetch.mockResolvedValueOnce(googleDocSibling(entry.name, entry.id)).mockResolvedValueOnce(Response.json({}));

  await directories.deleteFile(entry);
  expect(requests()).toEqual([listRequest('cloud:', ''), ['/operations/deletefile', { fs: 'cloud:', remote: entry.name }]]);
});

it('refuses to purge the first of two Drive folders with the same name at the root', async () => {
  const { directories, fetch, requests } = fakeRc();
  const listing = () => Response.json({ list: [folder(docs.path, docs.id), folder(docs.path, 'another-id')] });
  fetch.mockResolvedValueOnce(listing()).mockResolvedValueOnce(fsInfo()).mockResolvedValueOnce(listing());
  await directories.browse(root);
  await expect(directories.purge({ parent: root, name: docs.path, id: docs.id }))
    .rejects.toThrow('More than one folder named Docs. Rename one in the provider and try again.');
  expect(requests()).toEqual([listRequest('cloud:', ''), fsInfoRequest, listRequest('cloud:', '')]);
});

it.each([
  { children: [folder('old', 'another-id')], id: 'old-id', error: 'This folder changed on the remote. Refresh and try again.' },
  { children: [], id: 'old-id', error: 'This folder changed on the remote. Refresh and try again.' },
  { children: [folder('old', 'old-id')], id: undefined, error: 'This folder changed on the remote. Refresh and try again.' },
  { children: [folder('old', 'old-id'), folder('old', 'another-id')], id: 'old-id',
    error: 'More than one folder named old. Rename one in the provider and try again.' },
])('refuses purge with child IDs $children and requested ID $id', async ({ children, id, error }) => {
  const { directories, fetch, requests } = fakeRc();
  fetch.mockResolvedValueOnce(docsListing()).mockResolvedValueOnce(fsInfo()).mockResolvedValueOnce(Response.json({ list: children }));

  await directories.browse(root);
  await expect(directories.purge({ parent: docs, name: 'old', id })).rejects.toThrow(error);
  expect(requests()).toEqual([listRequest('cloud:', ''), fsInfoRequest, listRequest(fsFor(docs.id), '')]);
});

it('creates the remaining path under the deepest existing pinned folder', async () => {
  const { directories, fetch, requests } = fakeRc();
  const nestedListing = () => Response.json({ list: [folder('Nested', 'nested-id')] });
  fetch.mockResolvedValueOnce(docsListing()).mockResolvedValueOnce(fsInfo()).mockResolvedValueOnce(nestedListing())
    .mockResolvedValueOnce(Response.json({ list: [] })).mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(nestedListing())
    .mockResolvedValueOnce(Response.json({ list: [] })).mockResolvedValueOnce(Response.json({}));

  await directories.browse(root);
  await directories.mkdir(docs, 'Docs/Nested/New/Child');
  expect(requests()).toEqual([
    listRequest('cloud:', ''), fsInfoRequest, listRequest(fsFor(docs.id), ''), listRequest(fsFor('nested-id'), ''),
    ['/fscache/clear', {}], listRequest(fsFor(docs.id), ''), listRequest(fsFor('nested-id'), ''),
    ['/operations/mkdir', { fs: fsFor('nested-id'), remote: 'New/Child' }],
  ]);
});

it('refuses mkdir through a duplicate folder name', async () => {
  const { directories, fetch, requests } = fakeRc();
  fetch.mockResolvedValueOnce(docsListing()).mockResolvedValueOnce(fsInfo()).mockResolvedValueOnce(Response.json({
    list: [folder('Nested', 'nested-id'), folder('Nested', 'another-id')],
  }));

  await directories.browse(root);
  await expect(directories.mkdir(docs, 'Docs/Nested/New'))
    .rejects.toThrow('More than one folder named Nested. Rename one in the provider and try again.');
  expect(requests()).toEqual([listRequest('cloud:', ''), fsInfoRequest, listRequest(fsFor(docs.id), '')]);
});

it('clears the Drive cache and walks again before creating a renamed folder path', async () => {
  const { directories, fetch, requests } = fakeRc();
  const listing = (name: string) => Response.json({ list: [folder(name, 'nested-id')] });
  fetch.mockResolvedValueOnce(docsListing()).mockResolvedValueOnce(fsInfo()).mockResolvedValueOnce(listing('Nested'))
    .mockResolvedValueOnce(listing('Renamed')).mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(listing('Renamed')).mockResolvedValueOnce(Response.json({}));

  await directories.browse(root);
  await directories.browse(docs);
  await directories.mkdir(docs, 'Docs/Nested/New');
  expect(requests().slice(3)).toEqual([
    listRequest(fsFor(docs.id), ''), ['/fscache/clear', {}], listRequest(fsFor(docs.id), ''),
    ['/operations/mkdir', { fs: fsFor(docs.id), remote: 'Nested/New' }],
  ]);
});
