import type { RemoteEntry } from '@shared/types';

export async function browseDirectory(remote: string, path: string, signal?: AbortSignal): Promise<RemoteEntry[]> {
  signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const cancel = () => { void window.api.cancelBrowse(id); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await window.api.browse(remote, path, id);
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
