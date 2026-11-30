import type { RemoteEntry, RemoteQuota } from '@shared/types';

export const entry = (name: string): RemoteEntry => ({
  path: name, name, size: 128, mimeType: 'text/plain', modTime: '2026-01-01T00:00:00Z', isDir: false,
});

export const quota = (used: number): RemoteQuota => ({
  total: 1000, used, free: 1000 - used, trashed: 0, other: 0,
});
