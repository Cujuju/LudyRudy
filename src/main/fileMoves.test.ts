import { afterEach, expect, it, vi } from 'vitest';
import { parentRemotePath } from '@shared/remotePath';
import { openDirectories } from './directories';
import { fileMoves } from './fileMoves';
import { NO_CLOBBER, RcloneClient } from './rcloneClient';
import type { RcloneSupervisor } from './rcloneSupervisor';

const REMOTE = 'drive';
const SOURCE = 'Docs';
const DESTINATION = 'Archive';
const ref = (path: string, id?: string) => ({ parent: { remote: REMOTE, path: parentRemotePath(path) }, name: path.split('/').at(-1)!, id });
const FILE = ref('old.txt');
const DRIVE_FILE = ref(FILE.name, 'file-id');
const FOLDER = ref(SOURCE);

const json = (value: object) => Response.json(value);
const stat = (path?: string) => json({ item: path ? { Path: path, Name: path, Size: -1, IsDir: true } : null });
const file = (Path: string, ID?: string) => ({ Path, Name: Path.split('/').at(-1), ID, Size: 1, IsDir: false });
const list = (...paths: string[]) => json({ list: paths.map((path) => file(path)) });
const driveFileListing = () => json({ list: [file(DRIVE_FILE.name, DRIVE_FILE.id)] });
const folder = (Path: string, ID?: string) => ({ Path, Name: Path.split('/').at(-1), ID, Size: -1, IsDir: true });
const folders = (...entries: ReturnType<typeof folder>[]) => json({ list: entries });
const features = (caseInsensitive = false) => json({ Name: REMOTE, Features: { CaseInsensitive: caseInsensitive } });
const rcError = (error: string) => Response.json({ error }, { status: 500 });
const jobSubmitted = { jobid: 1, executeId: 'daemon' };
const sessionList = () => json({ jobids: [], executeId: jobSubmitted.executeId });
const pinningProbe = () => [sessionList(), features(), sessionList()];
const sessionRequest = ['/job/list', {}];
const jobStatus = (error = '') => json({ executeId: jobSubmitted.executeId, finished: true, success: !error, error });
const moveJob = (error?: string) => [json(jobSubmitted), jobStatus(error)];
const statusRequest = ['/job/status', { jobid: jobSubmitted.jobid }];

function setup(...responses: Response[]) {
  const rc = new RcloneClient('http://localhost:5572');
  const remote = { name: REMOTE, type: 'memory' };
  const config = { fingerprint: 'fixture', appDataRoot: false, hasResourceKey: false };
  const isCurrentClient = vi.fn(() => true);
  const daemon = {
    current: () => ({ daemon: { hostPlatform: 'win32', state: 'running', sessionId: jobSubmitted.executeId }, remotes: [remote] }),
    forRemote: () => rc, isCurrentClient, remoteInventoryEpoch: () => 0, remoteConfigIdentity: () => config,
  } as unknown as RcloneSupervisor;
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const requests = () => fetch.mock.calls.map(([url, request]) => [new URL(String(url)).pathname, JSON.parse(String(request?.body))]);
  const directories = openDirectories(daemon);
  return { ...fileMoves(daemon, directories), directories, remote, isCurrentClient, fetch, requests };
}

const folderPreflight = (caseInsensitive = false) => [features(caseInsensitive), stat(), list()];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('refuses to move the second of two Drive files with the same name', async () => {
  const report = ref('report.pdf', 'selected-id');
  const { moveFile, remote, requests } = setup(
    features(), stat(), json({ list: [file(report.name, 'another-id'), file(report.name, report.id)] }),
  );
  remote.type = 'drive';

  await expect(moveFile(report, 'renamed.pdf'))
    .rejects.toThrow('More than one file named report.pdf. Rename one in the provider and try again.');
  expect(requests()).toEqual([
    ['/operations/fsinfo', { fs: 'drive:' }],
    ['/operations/stat', { fs: 'drive:', remote: 'renamed.pdf' }],
    ['/operations/list', { fs: 'drive:', remote: '', _config: { UseServerModTime: true } }],
  ]);
});

it('refuses to move a Drive file that can resolve to a native Google Doc', async () => {
  const entry = ref('Report.docx', 'file-id');
  const destination = 'Renamed.docx';
  const { moveFile, remote, requests } = setup(
    features(), stat(), json({ list: [
      { ...file('Report', 'doc-id'), Size: -1, MimeType: 'application/vnd.google-apps.document' },
      file(entry.name, entry.id),
    ] }), ...moveJob(), list(destination),
  );
  remote.type = 'drive';

  await expect(moveFile(entry, destination))
    .rejects.toThrow('Report.docx can resolve to the Google Docs file Report. Rename one in the provider and try again.');
  expect(requests().map(([method]) => method)).toEqual(['/operations/fsinfo', '/operations/stat', '/operations/list']);
});

it('rejects a file created after preflight at the mutation boundary', async () => {
  const { moveFile, requests } = setup(features(), stat(), list(), ...moveJob('immutable file modified'));
  await expect(moveFile(FILE, 'new.txt')).rejects.toThrow('The destination already exists.');
  expect(requests()).toEqual([
    ['/operations/fsinfo', { fs: 'drive:' }],
    ['/operations/stat', { fs: 'drive:', remote: 'new.txt' }],
    ['/operations/list', { fs: 'drive:', remote: 'new.txt', _config: { UseServerModTime: true } }],
    ['/operations/movefile', { srcFs: 'drive:', srcRemote: 'old.txt', dstFs: 'drive:', dstRemote: 'new.txt', _config: NO_CLOBBER, _async: true }],
    statusRequest,
  ]);
});

it('rejects an occupied virtual prefix even when stat returns no item', async () => {
  const { moveFile, fetch } = setup(features(), stat(), list('keep.txt'));
  await expect(moveFile(FILE, DESTINATION)).rejects.toThrow('The destination already exists.');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('moves a Drive file to a name served by a stale directory cache entry', async () => {
  const root = { remote: REMOTE, path: '' };
  const { directories, remote, moveFile, fetch } = setup(
    folders(folder(DESTINATION, 'renamed-id')), ...pinningProbe(), features(), stat(), driveFileListing(),
  );
  remote.type = 'drive';
  await directories.browse(root);
  fetch.mockImplementationOnce(async (url) => new URL(String(url)).pathname === '/operations/movefile' ? json(jobSubmitted) : list('keep.txt'));
  fetch.mockResolvedValueOnce(jobStatus()).mockResolvedValueOnce(list(DESTINATION));
  await expect(moveFile(DRIVE_FILE, DESTINATION)).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(10);
});

it('reports a folder created after preflight alongside the moved file', async () => {
  const { moveFile } = setup(features(), stat(), list(), ...moveJob(), folders(folder(DESTINATION)));
  await expect(moveFile(FILE, DESTINATION))
    .rejects.toThrow('The destination already existed as a folder; both the moved file and folder now exist at the destination. Check both paths.');
});

it('confirms a file move by listing the parent instead of the file', async () => {
  const destination = 'Archive/new.txt';
  const { moveFile, fetch } = setup(features(), stat(), list(), ...moveJob());
  fetch.mockImplementationOnce(async (_url, request) => JSON.parse(String(request?.body)).remote === DESTINATION
    ? list(destination) : rcError('error in ListJSON: readdir new.txt: The system cannot find the path specified.'));
  await expect(moveFile(FILE, destination)).resolves.toBeUndefined();
});

it('moves between issued Drive folders and checks the deepest destination parent', async () => {
  const root = { remote: REMOTE, path: '' };
  const from = folder(SOURCE, 'source-id');
  const archive = folder(DESTINATION, 'archive-id');
  const deep = folder('Deep', 'deep-id');
  const { directories, remote, moveFile, requests } = setup(
    folders(from), ...pinningProbe(), features(), folders(archive), folders(deep), sessionList(),
    stat(), driveFileListing(), ...moveJob(), list('new.txt'),
  );
  remote.type = 'drive';
  await directories.browse(root);
  await expect(moveFile({ ...DRIVE_FILE, parent: { ...root, path: SOURCE, id: from.ID } }, 'Archive/Deep/new.txt')).resolves.toBeUndefined();
  const fs = (id: string | undefined) => ({ _name: REMOTE, root_folder_id: id, shared_with_me: 'false', starred_only: 'false' });
  const parentList = ['/operations/list', { fs: fs(deep.ID), remote: '', _config: { UseServerModTime: true } }];
  expect(requests().slice(8)).toEqual([
    ['/operations/stat', { fs: fs(deep.ID), remote: 'new.txt' }],
    ['/operations/list', { fs: fs(from.ID), remote: '', _config: { UseServerModTime: true } }],
    ['/operations/movefile', {
      srcFs: fs(from.ID), srcRemote: FILE.name, dstFs: fs(deep.ID), dstRemote: 'new.txt',
      _config: { ...NO_CLOBBER, ServerSideAcrossConfigs: true }, _async: true,
    }],
    statusRequest,
    parentList,
  ]);
});

it('allows a server-side move from an issued Drive folder to the remote root', async () => {
  const root = { remote: REMOTE, path: '' };
  const id = 'source-id';
  const { directories, remote, moveFile, requests } = setup(
    folders(folder(SOURCE, id)), ...pinningProbe(), features(), stat(), driveFileListing(), ...moveJob(), list('new.txt'),
  );
  remote.type = 'drive';
  await directories.browse(root);
  await expect(moveFile({ ...DRIVE_FILE, parent: { ...root, path: SOURCE, id } }, 'new.txt')).resolves.toBeUndefined();
  expect(requests()).toContainEqual(['/operations/movefile', {
    srcFs: { _name: REMOTE, root_folder_id: id, shared_with_me: 'false', starred_only: 'false' },
    srcRemote: FILE.name, dstFs: 'drive:', dstRemote: 'new.txt',
    _config: { ...NO_CLOBBER, ServerSideAcrossConfigs: true }, _async: true,
  }]);
});

it('reports an unconfirmed file move if postflight is unavailable', async () => {
  const { moveFile, fetch } = setup(features(), stat(), list(), ...moveJob());
  fetch.mockRejectedValueOnce(new TypeError('closed'));
  await expect(moveFile(FILE, DESTINATION))
    .rejects.toThrow('Could not confirm whether the move completed. Check both paths before retrying.');
});

it.each([['Docs', 'docs'], ['Docs/nested', 'docs'], ['Docs', 'docs/sub']])('rejects a case-insensitive directory move from %s to %s', async (source, destination) => {
  const { moveDirectory, fetch } = setup(features(true));
  const expected = source === SOURCE && destination === 'docs' ? 'The destination is an equivalent spelling of the source path on this remote.'
    : 'Choose a destination outside the source tree.';
  await expect(moveDirectory(ref(source), destination)).rejects.toThrow(expected);
  expect(fetch).toHaveBeenCalledOnce();
});

it('rejects a case-only file alias before issuing a mutation', async () => {
  const { moveFile, fetch } = setup(features(true));
  await expect(moveFile(ref('Report.txt'), 'report.txt'))
    .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
  expect(fetch).toHaveBeenCalledOnce();
});

it('rejects a Unicode normalization alias on a case-sensitive backend', async () => {
  const { moveFile, fetch } = setup(features(false));
  const source = 'caf\u00e9.txt';
  await expect(moveFile(ref(source), source.normalize('NFD')))
    .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([
  { contents: ['report.txt'], kind: 'populated' },
  { contents: [], kind: 'empty' },
])('refuses a Drive folder move to a shortcut that stat misses ($kind)', async ({ contents }) => {
  const source = ref('Docs/Source', 'selected');
  const parent = () => folders(folder(SOURCE, 'parent'));
  const { moveDirectory, remote, fetch, requests } = setup(
    features(), json({}), parent(), ...pinningProbe(), folders(folder(source.name, source.id)), sessionList(), parent(), stat(),
  );
  remote.type = 'drive';
  fetch.mockImplementationOnce(async (_url, request) => JSON.parse(String(request?.body)).remote === 'Again'
    ? list(...contents) : list('Docs/Source/report.txt'));
  for (const response of [...moveJob(), list('Docs/Again/report.txt'), stat()]) fetch.mockResolvedValueOnce(response);
  await expect(moveDirectory(source, 'Docs/Again')).rejects.toThrow('The destination already exists.');
  expect(requests().map(([method]) => method)).not.toContain('/sync/move');
});

it('reports the moved and remaining files after a late directory collision', async () => {
  const source = ref(SOURCE, 'selected');
  const { moveDirectory, remote, requests } = setup(
    features(), json({}), folders(folder(SOURCE, source.id)), ...pinningProbe(), stat(), rcError('directory not found'),
    list('Docs/sub/first.txt', 'Docs/second.txt'),
    ...moveJob('immutable file modified'), list('Docs/second.txt'), list('Archive/sub/first.txt', 'Archive/second.txt'),
  );
  remote.type = 'drive';
  await expect(moveDirectory(source, DESTINATION)).rejects.toThrow(
    'The destination already exists. Moved 1 of 2 files; 1 remain in the source folder. Check both folders before retrying.',
  );
  expect(requests().slice(1)).toEqual([
    ['/fscache/clear', {}],
    ['/operations/list', { fs: 'drive:', remote: '', _config: { UseServerModTime: true } }],
    sessionRequest,
    ['/operations/fsinfo', { fs: 'drive:' }],
    sessionRequest,
    ['/operations/stat', { fs: 'drive:', remote: DESTINATION }],
    ['/operations/list', { fs: 'drive:', remote: DESTINATION, _config: { UseServerModTime: true } }],
    ['/operations/list', { fs: 'drive:', remote: SOURCE, opt: { recurse: true } }],
    ['/sync/move', { srcFs: 'drive:Docs', dstFs: 'drive:Archive', createEmptySrcDirs: true, deleteEmptySrcDirs: true, _config: NO_CLOBBER, _async: true }],
    statusRequest,
    ['/operations/list', { fs: 'drive:', remote: SOURCE, opt: { recurse: true } }],
    ['/operations/list', { fs: 'drive:', remote: DESTINATION, opt: { recurse: true } }],
  ]);
});

it.each([
  { children: [folder('nested', 'replacement')], error: 'This folder changed on the remote.' },
  { children: [folder('nested', 'selected'), folder('nested', 'duplicate')], error: 'More than one folder named nested.' },
  { children: [], error: 'This folder changed on the remote.' },
])('refuses to move a Drive folder when verification returns $children', async ({ children, error }) => {
  const { moveDirectory, remote, requests } = setup(
    features(), json({}), folders(folder(SOURCE, 'parent')), ...pinningProbe(), folders(...children), sessionList(),
  );
  remote.type = 'drive';
  await expect(moveDirectory(ref('Docs/nested', 'selected'), DESTINATION)).rejects.toThrow(error);
  expect(requests().map(([method]) => method)).toEqual([
    '/operations/fsinfo', '/fscache/clear', '/operations/list', '/job/list', '/operations/fsinfo', '/job/list',
    '/operations/list', '/job/list',
  ]);
});

it('moves on a non-Drive remote without clearing caches or listing outside the moved paths', async () => {
  const { moveDirectory, moveFile, fetch, requests } = setup();
  fetch.mockImplementation(async (url) => {
    const method = new URL(String(url)).pathname;
    if (method === '/sync/move' || method === '/operations/movefile') return json(jobSubmitted);
    if (method === '/job/status') return jobStatus();
    return method === '/operations/fsinfo' ? features() : method === '/operations/stat' ? stat() : json({ list: [] });
  });
  await moveDirectory(ref('bucket/data/old'), 'bucket/data/new');
  await moveFile(ref('bucket/data/a/x.txt'), 'bucket/data/b/x.txt');
  const sent = requests();
  expect(sent.map(([method]) => method)).not.toContain('/fscache/clear');
  const listed = sent.filter(([method]) => method === '/operations/list').map(([, body]) => body.remote);
  expect(listed.filter((remote: string) => !remote.startsWith('bucket/data/'))).toEqual([]);
});

it('reports zero progress when a late file blocks the destination root', async () => {
  const { moveDirectory } = setup(
    ...folderPreflight(), list('Docs/note.txt'), ...moveJob('is a file not a directory'), list('Docs/note.txt'), list(),
  );
  await expect(moveDirectory(FOLDER, DESTINATION))
    .rejects.toThrow('The destination already exists. No files were moved.');
});

it.each([
  { Path: 'Docs/nested', Name: 'nested', Size: -1, IsDir: true },
  { Path: 'Docs/nested/deep/note.txt', Name: 'note.txt', Size: 1, IsDir: false },
])('reports a file blocking the source directory for $Path', async (entry) => {
  const source = () => json({ list: [entry] });
  const { moveDirectory } = setup(...folderPreflight(), source(), ...moveJob('failed to move'), source(), list('Archive/nested'));
  await expect(moveDirectory(FOLDER, DESTINATION))
    .rejects.toThrow('The destination contains paths that are still present in the source folder. No files were moved.');
});

it.each(['remaining source', 'extra destination entry'])('reports the conflict when postflight finds a %s', async (evidence) => {
  const postflight = evidence === 'remaining source' ? [list('Archive/note.txt'), stat(SOURCE)] : [list('Archive/note.txt', 'Archive/keep.txt')];
  const { moveDirectory } = setup(...folderPreflight(), list('Docs/note.txt'), ...moveJob(), ...postflight);
  await expect(moveDirectory(FOLDER, DESTINATION)).rejects.toThrow(evidence === 'remaining source'
    ? 'The folder moved, but the source folder still exists. Check both folders.'
    : 'The destination contains entries that were not in the source folder when the move started. Check both folders.');
});

it('accepts a destination snapshot with equivalent casing on a case-insensitive backend', async () => {
  const { moveDirectory } = setup(...folderPreflight(true), list('DOCS/Note.txt'), ...moveJob(), list('archive/note.txt'), stat());
  await expect(moveDirectory(FOLDER, DESTINATION)).resolves.toBeUndefined();
});

it('rejects a daemon change during the directory snapshot before mutating', async () => {
  const { moveDirectory, fetch, isCurrentClient } = setup(...folderPreflight());
  fetch.mockImplementationOnce(async () => {
    isCurrentClient.mockReturnValue(false);
    return list('Docs/note.txt');
  });
  await expect(moveDirectory(FOLDER, DESTINATION)).rejects.toThrow('The rclone daemon changed during move setup.');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each([
  { kind: 'file', failure: 'transport' }, { kind: 'file', failure: 'timeout' }, { kind: 'file', failure: 'response body' },
  { kind: 'file', failure: 'truncated JSON' }, { kind: 'folder', failure: 'truncated JSON' },
  { kind: 'folder', failure: 'transport' }, { kind: 'folder', failure: 'timeout' },
  { kind: 'file', failure: 502 }, { kind: 'folder', failure: 504 },
])('reports an uncertain $kind move after a $failure failure', async ({ kind, failure }) => {
  const isFile = kind === 'file';
  const beforeMove = isFile ? [features(), stat(), list()] : [...folderPreflight(), list('Docs/note.txt')];
  const { moveFile, moveDirectory, fetch } = setup(...beforeMove);
  if (failure === 'response body') {
    fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError('closed')) })));
  } else if (failure === 'truncated JSON') {
    fetch.mockResolvedValueOnce(new Response('{'));
  } else if (typeof failure === 'number') {
    fetch.mockResolvedValueOnce(new Response(null, { status: failure }));
  } else {
    if (failure === 'timeout') vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    fetch.mockRejectedValueOnce(new TypeError('closed'));
  }
  await (isFile
    ? expect(moveFile(FILE, 'new.txt'))
      .rejects.toThrow('Could not confirm whether the move completed. Check both paths before retrying.')
    : expect(moveDirectory(FOLDER, DESTINATION))
      .rejects.toThrow('Could not confirm whether the folder move completed. Check both folders before retrying.'));
  expect(fetch).toHaveBeenCalledTimes(beforeMove.length + 1);
});
