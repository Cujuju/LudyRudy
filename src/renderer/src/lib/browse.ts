import type { DirectoryRef, RemoteEntry } from '@shared/types';

export async function browseDirectory(dir: DirectoryRef, signal?: AbortSignal): Promise<RemoteEntry[]> {
  signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const cancel = () => { void window.api.cancelBrowse(id); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await window.api.browse(dir, id);
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
