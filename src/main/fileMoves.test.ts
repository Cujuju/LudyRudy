import { afterEach, expect, it, vi } from 'vitest';
import { moveDirectory, moveFile } from './fileMoves';
import { NO_CLOBBER, RcloneClient } from './rcloneClient';
import type { RcloneSupervisor } from './rcloneSupervisor';

const REMOTE = 'drive';
const SOURCE = 'Docs';
const DESTINATION = 'Archive';

const json = (value: object) => Response.json(value);
const stat = (path?: string) => json({ item: path ? { Path: path, Name: path, Size: -1, IsDir: true } : null });
const list = (...paths: string[]) => json({
  list: paths.map((path) => ({ Path: path, Name: path.split('/').at(-1), Size: 1, IsDir: false })),
});
const features = (caseInsensitive = false) => json({ Features: { CaseInsensitive: caseInsensitive } });
const rcError = (error: string) => Response.json({ error }, { status: 500 });

function setup(...responses: Response[]) {
  const rc = new RcloneClient('http://localhost:5572');
  const forRemote = vi.fn(() => rc);
  const daemon = { current: () => ({ daemon: { hostPlatform: 'win32' } }), forRemote } as unknown as RcloneSupervisor;
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const requests = () => fetch.mock.calls.map(([url, request]) => [new URL(String(url)).pathname, JSON.parse(String(request?.body))]);
  return { daemon, rc, forRemote, fetch, requests };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('rejects a file created after preflight at the mutation boundary', async () => {
  const { daemon, requests } = setup(features(), stat(), rcError('error in ListJSON: directory not found'), rcError('immutable file modified'));
  await expect(moveFile(daemon, REMOTE, 'old.txt', REMOTE, 'new.txt')).rejects.toThrow('The destination already exists.');
  expect(requests()).toEqual([
    ['/operations/fsinfo', { fs: 'drive:' }],
    ['/operations/stat', { fs: 'drive:', remote: 'new.txt' }],
    ['/operations/list', { fs: 'drive:', remote: 'new.txt', _config: { UseServerModTime: true } }],
    ['/operations/movefile', { srcFs: 'drive:', srcRemote: 'old.txt', dstFs: 'drive:', dstRemote: 'new.txt', _config: NO_CLOBBER }],
  ]);
});

it('rejects an occupied virtual prefix even when stat returns no item', async () => {
  const { daemon, fetch } = setup(features(), stat(), list('Archive/keep.txt'));
  await expect(moveFile(daemon, REMOTE, 'old.txt', REMOTE, DESTINATION)).rejects.toThrow('The destination already exists.');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('reports a folder created after preflight alongside the moved file', async () => {
  const parent = json({ list: [{ Path: DESTINATION, Name: DESTINATION, Size: -1, IsDir: true }] });
  const { daemon } = setup(features(), stat(), list(), json({}), parent);
  await expect(moveFile(daemon, REMOTE, 'old.txt', REMOTE, DESTINATION))
    .rejects.toThrow('The destination already existed as a folder; both the moved file and folder now exist at the destination. Check both paths.');
});

it('confirms a file move by listing the parent instead of the file', async () => {
  const destination = 'Archive/new.txt';
  const { daemon, fetch } = setup(features(), stat(), list(), json({}));
  fetch.mockImplementationOnce(async (_url, request) => JSON.parse(String(request?.body)).remote === DESTINATION
    ? list(destination) : rcError('error in ListJSON: readdir new.txt: The system cannot find the path specified.'));
  await expect(moveFile(daemon, REMOTE, 'old.txt', REMOTE, destination)).resolves.toBeUndefined();
});

it('reports an unconfirmed file move if postflight is unavailable', async () => {
  const { daemon, fetch } = setup(features(), stat(), list(), json({}));
  fetch.mockRejectedValueOnce(new TypeError('closed'));
  await expect(moveFile(daemon, REMOTE, 'old.txt', REMOTE, DESTINATION))
    .rejects.toThrow('Could not confirm whether the move completed. Check both paths before retrying.');
});

it.each([['Docs', 'docs'], ['Docs/nested', 'docs'], ['Docs', 'docs/sub']])('rejects a case-insensitive directory move from %s to %s', async (source, destination) => {
  const { daemon, fetch } = setup(features(true));
  const expected = source === SOURCE && destination === 'docs' ? 'The destination is an equivalent spelling of the source path on this remote.'
    : 'Choose a destination outside the source tree.';
  await expect(moveDirectory(daemon, REMOTE, source, destination)).rejects.toThrow(expected);
  expect(fetch).toHaveBeenCalledOnce();
});

it('rejects a case-only file alias before issuing a mutation', async () => {
  const { daemon, fetch } = setup(features(true));
  await expect(moveFile(daemon, REMOTE, 'Report.txt', REMOTE, 'report.txt'))
    .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
  expect(fetch).toHaveBeenCalledOnce();
});

it('rejects a Unicode normalization alias on a case-sensitive backend', async () => {
  const { daemon, fetch } = setup(features(false), stat(), list(), json({}), list());
  const source = 'caf\u00e9.txt';
  await expect(moveFile(daemon, REMOTE, source, REMOTE, source.normalize('NFD')))
    .rejects.toThrow('The destination is an equivalent spelling of the source path on this remote.');
  expect(fetch).toHaveBeenCalledOnce();
});

it('reports the moved and remaining files after a late directory collision', async () => {
  const { daemon, requests } = setup(
    features(), stat(), list(), list('Docs/sub/first.txt', 'Docs/second.txt'),
    rcError('immutable file modified'), list('Docs/second.txt'), list('Archive/sub/first.txt', 'Archive/second.txt'),
  );
  await expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION)).rejects.toThrow(
    'The destination already exists. Moved 1 of 2 files; 1 remain in the source folder. Check both folders before retrying.',
  );
  expect(requests().slice(3)).toEqual([
    ['/operations/list', { fs: 'drive:', remote: SOURCE, opt: { recurse: true } }],
    ['/sync/move', { srcFs: 'drive:Docs', dstFs: 'drive:Archive', createEmptySrcDirs: true, deleteEmptySrcDirs: true, _config: NO_CLOBBER }],
    ['/operations/list', { fs: 'drive:', remote: SOURCE, opt: { recurse: true } }],
    ['/operations/list', { fs: 'drive:', remote: DESTINATION, opt: { recurse: true } }],
  ]);
});

it('reports zero progress when a late file blocks the destination root', async () => {
  const { daemon } = setup(
    features(), stat(), list(), list('Docs/note.txt'), rcError('is a file not a directory'), list('Docs/note.txt'), list(),
  );
  await expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION))
    .rejects.toThrow('The destination already exists. No files were moved.');
});

it.each([
  { Path: 'Docs/nested', Name: 'nested', Size: -1, IsDir: true },
  { Path: 'Docs/nested/deep/note.txt', Name: 'note.txt', Size: 1, IsDir: false },
])('reports a file blocking the source directory for $Path', async (entry) => {
  const source = () => json({ list: [entry] });
  const { daemon } = setup(features(), stat(), list(), source(), rcError('failed to move'), source(), list('Archive/nested'));
  await expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION))
    .rejects.toThrow('The destination contains paths that are still present in the source folder. No files were moved.');
});

it.each(['remaining source', 'extra destination entry'])('reports the conflict when postflight finds a %s', async (evidence) => {
  const postflight = evidence === 'remaining source' ? [list('Archive/note.txt'), stat(SOURCE)] : [list('Archive/note.txt', 'Archive/keep.txt')];
  const { daemon } = setup(features(), stat(), list(), list('Docs/note.txt'), json({}), ...postflight);
  await expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION)).rejects.toThrow(evidence === 'remaining source'
    ? 'The folder moved, but the source folder still exists. Check both folders.'
    : 'The destination contains entries that were not in the source folder when the move started. Check both folders.');
});

it('accepts a destination snapshot with equivalent casing on a case-insensitive backend', async () => {
  const { daemon } = setup(features(true), stat(), list(), list('DOCS/Note.txt'), json({}), list('archive/note.txt'), stat());
  await expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION)).resolves.toBeUndefined();
});

it('rejects a daemon change during the directory snapshot before mutating', async () => {
  const { daemon, rc, fetch, forRemote } = setup(features(), stat(), list(), list('Docs/note.txt'));
  forRemote.mockReturnValueOnce(rc).mockReturnValue(new RcloneClient('http://localhost:5573'));
  await expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION)).rejects.toThrow('The rclone daemon changed during move setup.');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each([
  { kind: 'file', failure: 'transport' }, { kind: 'file', failure: 'timeout' }, { kind: 'file', failure: 'response body' },
  { kind: 'file', failure: 'truncated JSON' }, { kind: 'folder', failure: 'truncated JSON' },
  { kind: 'folder', failure: 'transport' }, { kind: 'folder', failure: 'timeout' },
  { kind: 'file', failure: 502 }, { kind: 'folder', failure: 504 },
])('reports an uncertain $kind move after a $failure failure', async ({ kind, failure }) => {
  const isFile = kind === 'file';
  const beforeMove = [features(), stat(), list(), ...(isFile ? [] : [list('Docs/note.txt')])];
  const { daemon, fetch } = setup(...beforeMove);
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
    ? expect(moveFile(daemon, REMOTE, 'old.txt', REMOTE, 'new.txt'))
      .rejects.toThrow('Could not confirm whether the move completed. Check both paths before retrying.')
    : expect(moveDirectory(daemon, REMOTE, SOURCE, DESTINATION))
      .rejects.toThrow('Could not confirm whether the folder move completed. Check both folders before retrying.'));
  expect(fetch).toHaveBeenCalledTimes(beforeMove.length + 1);
});
