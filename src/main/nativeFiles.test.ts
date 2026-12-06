import { afterEach, expect, it, vi } from 'vitest';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { openDirectories } from './directories';
import { nativeFiles } from './nativeFiles';
import { NO_CLOBBER, REPLACE_EXISTING, RcloneClient } from './rcloneClient';
import type { RcloneSupervisor } from './rcloneSupervisor';

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() }));
const docs = { remote: 'drive', path: 'docs' };
const executeId = 'daemon';
const jobSubmitted = (jobid: number) => Response.json({ jobid, executeId });
const jobStatus = (error = '') => Response.json({ executeId, finished: true, success: !error, error });
vi.mock('electron', () => ({ dialog, shell: {} }));
vi.mock('node:fs/promises', { spy: true });
vi.mock('./paths', () => ({}));
vi.mock('./window', () => ({ mainWindow: () => undefined }));
vi.mock('./rcloneSupervisor', () => ({
  errorMessage: (error: Error) => error.message,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function managedFiles() {
  const client = new RcloneClient('http://localhost:5572');
  const daemon = {
    current: () => ({ daemon: { state: 'running', mode: 'managed', hostPlatform: process.platform, pid: null }, remotes: [] }),
    forRemote: () => client,
    isCurrentClient: (rc: RcloneClient) => rc === client,
    remoteInventoryEpoch: () => 0,
  } as unknown as RcloneSupervisor;
  return nativeFiles(daemon, openDirectories(daemon));
}

it('lists only unused Windows drive roots in letter order', async () => {
  const existing = await stat(import.meta.filename);
  vi.mocked(stat).mockImplementation(async (path) => {
    if (path === 'C:\\' || path === 'E:\\') return existing;
    const code = path === 'F:\\' ? 'EBUSY' : 'ENOENT';
    throw Object.assign(new Error(code), { code });
  });
  const files = managedFiles();
  const taken = ['g:\\', 'H:', 'I:/', 'J:\\Mounts\\x'];
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  const letters = await files.unusedDriveLetters(taken);
  expect(letters.slice(0, 3)).toEqual(['D:\\', 'J:\\', 'K:\\']);
  expect(letters).toHaveLength(18);
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  await expect(files.unusedDriveLetters(taken)).resolves.toEqual([]);
});

it('starts the directory picker at the nearest existing directory', async () => {
  dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  const folder = import.meta.dirname;
  await managedFiles().pickDirectory(resolve(folder, 'nativeFiles.test.ts', 'missing', 'nested'));
  expect(dialog.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: folder }));
});

it.each([undefined, 'relative', null as unknown as string, '\\\\cloud\\remote'])('starts the directory picker at home for %s', async (path) => {
  dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  await managedFiles().pickDirectory(path);
  expect(dialog.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: homedir() }));
});

it.skipIf(process.platform !== 'win32')('keeps native open selections out of Windows Recent Items', async () => {
  dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  const files = managedFiles();
  await files.pickDirectory();
  await files.pickRcloneBinary();
  await files.uploadFiles(docs);
  expect(dialog.showOpenDialog.mock.calls.map(([options]) => options.properties)).toEqual([
    ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    ['openFile', 'dontAddToRecent'],
    ['openFile', 'multiSelections', 'dontAddToRecent'],
  ]);
});

it.skipIf(process.platform === 'win32')('downloads a literal POSIX filename and preserves its suggested name', async () => {
  const name = 'part\\name\r\n.txt';
  const savePath = resolve(name);
  dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: savePath });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(jobSubmitted(1)).mockResolvedValueOnce(jobStatus());
  vi.stubGlobal('fetch', fetch);
  await expect(managedFiles().downloadFile({ parent: docs, name }, name)).resolves.toBe(true);
  expect(dialog.showSaveDialog).toHaveBeenCalledWith({ defaultPath: name });
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({ srcRemote: `docs/${name}`, dstRemote: name });
});

it('reports completed and skipped uploads after a destination appears during the batch', async () => {
  const first = resolve('first.txt');
  const second = resolve('second.txt');
  dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [first, second, resolve('third.txt')] });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ Features: { CaseInsensitive: false } }))
    .mockResolvedValueOnce(Response.json({ list: [] }))
    .mockResolvedValueOnce(jobSubmitted(1))
    .mockResolvedValueOnce(jobStatus())
    .mockResolvedValueOnce(jobSubmitted(2))
    .mockResolvedValueOnce(jobStatus('immutable file modified'));
  vi.stubGlobal('fetch', fetch);
  await expect(managedFiles().uploadFiles(docs)).resolves.toEqual({
    uploaded: ['first.txt'],
    skipped: ['third.txt'],
    failure: { file: 'second.txt', message: 'The destination already exists.' },
  });
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(fetch.mock.calls.map(([url, request]) => [new URL(String(url)).pathname, JSON.parse(String(request?.body))])).toEqual([
    ['/operations/fsinfo', { fs: 'drive:' }],
    ['/operations/list', { fs: 'drive:', remote: 'docs', _config: { UseServerModTime: true } }],
    ['/operations/copyfile', {
      srcFs: dirname(first), srcRemote: basename(first), dstFs: 'drive:', dstRemote: 'docs/first.txt',
      _config: NO_CLOBBER, _async: true,
    }],
    ['/job/status', { jobid: 1 }],
    ['/operations/copyfile', {
      srcFs: dirname(second), srcRemote: basename(second), dstFs: 'drive:', dstRemote: 'docs/second.txt',
      _config: NO_CLOBBER, _async: true,
    }],
    ['/job/status', { jobid: 2 }],
  ]);
});

it.each([
  { choice: 'Cancel', isDir: false, uploaded: [], config: undefined },
  { choice: 'Keep both', isDir: false, uploaded: ['name (1).txt'], config: NO_CLOBBER },
  { choice: 'Replace', isDir: false, uploaded: ['name.txt'], config: REPLACE_EXISTING },
  { choice: 'Replace', isDir: false, uploaded: ['cafe\u0301.txt'], config: REPLACE_EXISTING, name: 'caf\u00e9.txt', names: ['cafe\u0301.txt'], detail: 'caf\u00e9.txt (existing: cafe\u0301.txt)' },
  { choice: 'Cancel', isDir: false, uploaded: [], config: undefined, name: 'caf\u00e9.txt', names: ['caf\u00e9.txt', 'cafe\u0301.txt'] },
  { choice: 'Cancel', isDir: true, uploaded: [], config: undefined },
])('handles $choice for an existing destination (isDir=$isDir, names=$names)', async ({ choice, isDir, uploaded, config, name = 'name.txt', names = [name], detail = name }) => {
  const buttons = isDir || names.length > 1 ? ['Keep both', 'Cancel'] : ['Keep both', 'Replace', 'Cancel'];
  dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [resolve(name)] });
  dialog.showMessageBox.mockResolvedValue({ response: buttons.indexOf(choice) });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ Features: { CaseInsensitive: false } }))
    .mockResolvedValueOnce(Response.json({ list: names.map((Name) => ({ Path: Name, Name, Size: 12, IsDir: isDir })) }))
    .mockResolvedValueOnce(jobSubmitted(1))
    .mockResolvedValueOnce(jobStatus());
  vi.stubGlobal('fetch', fetch);
  await expect(managedFiles().uploadFiles(docs)).resolves.toEqual({ uploaded });
  expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'warning', noLink: true, buttons, defaultId: 0, cancelId: buttons.indexOf('Cancel'), detail,
  }));
  const copies = fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/operations/copyfile');
  expect(copies.map(([, request]) => JSON.parse(String(request?.body)))).toEqual(uploaded.map((destination) =>
    expect.objectContaining({ srcRemote: name, dstRemote: `docs/${destination}`, _config: config })));
});

it('keeps both repeated basenames without offering Replace', async () => {
  dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [resolve('one', 'same.txt'), resolve('two', 'same.txt')] });
  dialog.showMessageBox.mockResolvedValue({ response: 0 });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ Features: { CaseInsensitive: false } }))
    .mockResolvedValueOnce(Response.json({ list: [] }))
    .mockResolvedValueOnce(jobSubmitted(1))
    .mockResolvedValueOnce(jobStatus())
    .mockResolvedValueOnce(jobSubmitted(2))
    .mockResolvedValueOnce(jobStatus());
  vi.stubGlobal('fetch', fetch);
  const uploaded = ['same.txt', 'same (1).txt'];
  await expect(managedFiles().uploadFiles(docs)).resolves.toEqual({ uploaded });
  expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    buttons: ['Keep both', 'Cancel'], defaultId: 0, cancelId: 1, detail: 'same.txt',
  }));
  const copies = fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/operations/copyfile');
  expect(copies.map(([, request]) => JSON.parse(String(request?.body)))).toEqual(uploaded.map((name) =>
    expect.objectContaining({ srcRemote: 'same.txt', dstRemote: `docs/${name}`, _config: NO_CLOBBER })));
});
