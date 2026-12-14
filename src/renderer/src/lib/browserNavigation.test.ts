import { createMemo, createRoot, createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DirectoryRef, RemoteEntry } from '@shared/types';
import { createBrowserCache, directoryKey, isBrowserView, type BrowserView } from './browserCache';
import {
  browserBreadcrumbs, breadcrumbTarget, createBrowserMutations, createSavedViewport,
  openDirectoryTarget, persistedBrowserView, type BrowserTarget,
} from './browserNavigation';
import { indexEntries } from './fileTypes';

const SCOPE = { sessionId: 'session-1', configId: 'config-1' };
const TWIN_A: DirectoryRef = { remote: 'gdrive', path: 'docs', id: 'id-a' };
const TWIN_B: DirectoryRef = { remote: 'gdrive', path: 'docs', id: 'id-b' };
const CHILD_B: DirectoryRef = { remote: 'gdrive', path: 'docs/sub', id: 'id-sub-b' };

function fileEntry(path: string, id?: string, isDir = false): RemoteEntry {
  return {
    path,
    name: path.split('/').at(-1) ?? path,
    size: isDir ? -1 : 10,
    mimeType: isDir ? 'inode/directory' : 'text/plain',
    modTime: '2026-12-01T00:00:00Z',
    isDir,
    id,
  };
}

function createApiMock() {
  return {
    mkdir: vi.fn(async () => undefined),
    moveDirectory: vi.fn(async () => undefined),
    moveFile: vi.fn(async () => undefined),
    purge: vi.fn(async () => undefined),
    deleteFile: vi.fn(async () => undefined),
    uploadFiles: vi.fn(async () => ({ uploaded: [] as string[], skipped: [] as string[] })),
  };
}

afterEach(() => vi.useRealTimers());

describe('browser breadcrumbs and trail', () => {
  it('preserves twin folder B ID when navigating into a child and back via breadcrumb', () => {
    const atB = openDirectoryTarget([], TWIN_B);
    expect(atB).toEqual({ ...TWIN_B, trail: [TWIN_B] });

    const crumbsAtB = browserBreadcrumbs(atB, atB.trail);
    const atChild = openDirectoryTarget(crumbsAtB, CHILD_B);
    expect(atChild).toEqual({ ...CHILD_B, trail: [TWIN_B, CHILD_B] });

    const crumbsAtChild = browserBreadcrumbs(atChild, atChild.trail);
    expect(crumbsAtChild).toEqual([
      { name: 'docs', ...TWIN_B },
      { name: 'sub', ...CHILD_B },
    ]);

    const backToB = breadcrumbTarget(crumbsAtChild, 0);
    expect(backToB).toEqual({ ...TWIN_B, trail: [TWIN_B] });
    expect(directoryKey(backToB!.remote, backToB!.path, backToB!.id)).toBe(directoryKey('gdrive', 'docs', 'id-b'));
  });

  it('drops mismatched ancestor IDs when the trail does not match the current path or remote', () => {
    const mismatched = browserBreadcrumbs(
      { remote: 'gdrive', path: 'other/sub', id: 'sub-id' },
      [TWIN_A, { remote: 'gdrive', path: 'docs/sub', id: 'old-sub' }],
    );
    expect(mismatched).toEqual([
      { name: 'other', remote: 'gdrive', path: 'other', id: undefined },
      { name: 'sub', remote: 'gdrive', path: 'other/sub', id: 'sub-id' },
    ]);

    const otherRemote = browserBreadcrumbs(
      { remote: 'backup', path: 'docs/sub', id: 'backup-sub' },
      [TWIN_A],
    );
    expect(otherRemote[0]?.id).toBeUndefined();
    expect(otherRemote[1]?.id).toBe('backup-sub');
  });
});

describe('browser saved viewport', () => {
  it('never leaks scrolled twin folder A scroll offset onto unvisited sibling B and persists without ID', () => {
    vi.useFakeTimers();
    const written: BrowserView[] = [];
    const cache = createBrowserCache();
    const { dispose } = createRoot((dispose) => {
      const [directory, setDirectory] = createSignal<DirectoryRef>(TWIN_A);
      const viewport = createSavedViewport({
        initialView: undefined,
        directory,
        write: (view) => written.push(view),
      });

      const keyA = directoryKey(TWIN_A.remote, TWIN_A.path, TWIN_A.id);
      const keyB = directoryKey(TWIN_B.remote, TWIN_B.path, TWIN_B.id);
      cache.saveScroll(keyA, 420);
      viewport.persist(420);
      viewport.flush();

      expect(written.at(-1)).toEqual({ remote: 'gdrive', path: 'docs', top: 420 });
      expect('id' in written.at(-1)!).toBe(false);

      // Move to unvisited twin B before parent or B finishes loading.
      setDirectory(TWIN_B);
      expect(cache.restoreScroll(keyB, viewport.savedScroll(keyB))).toBe(0);

      // Syncing B updates the in-memory anchor and persisted view while A keeps its cached scroll.
      viewport.syncLoaded(keyB, cache.restoreScroll);
      expect(written.at(-1)).toEqual({ remote: 'gdrive', path: 'docs', top: 0 });
      expect(cache.restoreScroll(keyA, viewport.savedScroll(keyA))).toBe(420);
      return { dispose };
    });
    dispose();
  });

  it('loads legacy ID-less saved views and strips any stale ID from initial view', () => {
    const legacy = { remote: 'gdrive', path: 'docs', top: 310 };
    expect(isBrowserView(legacy)).toBe(true);

    const { dispose } = createRoot((dispose) => {
      const [directory] = createSignal<DirectoryRef>({ remote: 'gdrive', path: 'docs' });
      const viewport = createSavedViewport({
        initialView: { ...legacy, id: 'stale-id' } as BrowserView,
        directory,
        write: vi.fn(),
      });

      expect(viewport.savedScroll(directoryKey('gdrive', 'docs'))).toBe(310);
      expect(viewport.savedScroll(directoryKey('gdrive', 'docs', 'stale-id'))).toBe(0);
      expect(viewport.savedScroll(directoryKey('gdrive', 'docs', 'id-b'))).toBe(0);
      expect(persistedBrowserView({ remote: 'gdrive', path: 'docs', id: 'id-a', top: 15 }))
        .toEqual({ remote: 'gdrive', path: 'docs', top: 15 });
      return { dispose };
    });
    dispose();
  });
});

describe('browser dialogs snapshot refs on open', () => {
  it('acts on the DirectoryRef and EntryRef captured when each dialog opened after navigation', async () => {
    const api = createApiMock();
    const cache = createBrowserCache();
    const updatePreview = vi.fn();
    const refresh = vi.fn(async () => undefined);
    const focusFileRow = vi.fn();
    const fileInA = fileEntry('docs/report.txt', 'file-a');
    const folderInA = fileEntry('docs/child', 'folder-a', true);

    const { dispose, run } = createRoot((dispose) => {
      const [target, setTarget] = createSignal<BrowserTarget>({ ...TWIN_A, trail: [TWIN_A] });
      const directory = createMemo<DirectoryRef>(() => ({ remote: target().remote, path: target().path, id: target().id }));
      const key = createMemo(() => directoryKey(directory().remote, directory().path, directory().id));
      const [entries, setEntries] = createSignal<RemoteEntry[]>([fileInA, folderInA]);
      const filtered = createMemo(() => indexEntries(entries()));
      const mutations = createBrowserMutations({
        directory,
        key,
        filtered,
        grid: () => false,
        scope: SCOPE,
        sameSession: () => true,
        disposed: () => false,
        cache,
        updatePreview,
        refresh,
        focusFileRow,
        api,
      });

      const run = async () => {
        // Delete file: open on A, navigate to twin B, then submit.
        mutations.confirmDelete(fileInA);
        const pendingFile = mutations.deleting()!;
        setTarget({ ...TWIN_B, trail: [TWIN_B] });
        setEntries([fileEntry('docs/other.txt', 'file-b')]);
        await mutations.remove(pendingFile);
        expect(api.deleteFile).toHaveBeenCalledWith(SCOPE, { parent: TWIN_A, name: 'report.txt', id: 'file-a' });
        expect(updatePreview).not.toHaveBeenCalled();
        expect(focusFileRow).not.toHaveBeenCalled();
        expect(mutations.deleting()).toBeUndefined();

        // Delete folder: open on A, navigate to twin B, then submit.
        setTarget({ ...TWIN_A, trail: [TWIN_A] });
        mutations.confirmDelete(folderInA);
        const pendingFolder = mutations.deleting()!;
        setTarget({ ...TWIN_B, trail: [TWIN_B] });
        await mutations.remove(pendingFolder);
        expect(api.purge).toHaveBeenCalledWith(SCOPE, { parent: TWIN_A, name: 'child', id: 'folder-a' });

        // New folder: open on A, navigate to twin B, then submit.
        setTarget({ ...TWIN_A, trail: [TWIN_A] });
        mutations.newFolder();
        const createDialog = mutations.edit()!;
        setTarget({ ...TWIN_B, trail: [TWIN_B] });
        await createDialog.submit('docs/created');
        expect(api.mkdir).toHaveBeenCalledWith(SCOPE, TWIN_A, 'docs/created');

        // Rename: open on A, navigate to twin B, then submit.
        setTarget({ ...TWIN_A, trail: [TWIN_A] });
        mutations.rename(fileInA);
        const renameDialog = mutations.edit()!;
        setTarget({ ...TWIN_B, trail: [TWIN_B] });
        await renameDialog.submit('docs/renamed.txt');
        expect(api.moveFile).toHaveBeenCalledWith(SCOPE, { parent: TWIN_A, name: 'report.txt', id: 'file-a' }, 'docs/renamed.txt');

        // Breadcrumb return to B targets B's ID for upload.
        const atChild = openDirectoryTarget([TWIN_B], CHILD_B);
        setTarget(atChild);
        const backToB = breadcrumbTarget(browserBreadcrumbs(atChild, atChild.trail), 0)!;
        setTarget(backToB);
        await mutations.upload();
        expect(api.uploadFiles).toHaveBeenCalledWith(SCOPE, TWIN_B);
      };
      return { dispose, run };
    });

    try {
      await run();
    } finally {
      dispose();
    }
  });
});
