import { renderToString } from 'solid-js/web';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSnapshot } from '@shared/ipc';
import type { PageProps } from '../store';

// The full icon set is slow to load under SSR; every icon renders nothing here.
vi.mock('lucide-solid', () => new Proxy({}, { has: () => true, get: (_, name) => name === 'then' ? undefined : () => null }));

const snapshot = (mode: 'managed' | 'attached', platform: string, rcloneInstalled: boolean) => ({
  daemon: { mode, state: 'running', hostPlatform: platform },
  prereqs: { platform, rcloneInstalled, mountBackend: { available: true, name: 'FUSE', details: '', installUrl: '' } },
}) as unknown as AppSnapshot;

async function render(state: AppSnapshot, mountingOnly = false) {
  const { Prerequisites } = await import('./MountLedger');
  const store = { snapshot: () => state } as unknown as PageProps['store'];
  return renderToString(() => <Prerequisites store={store} navigate={() => undefined} mountingOnly={mountingOnly} />);
}

beforeEach(() => vi.stubGlobal('window', { api: { platform: 'win32' } }));

describe('Prerequisites', () => {
  it('reports a missing rclone binary for the managed daemon', async () => {
    const html = await render(snapshot('managed', 'win32', false));
    expect(html).toContain('Local setup');
    expect(html).toContain('rclone binary missing');
  });

  it('ignores the local rclone binary when attached to a daemon', async () => {
    expect(await render(snapshot('attached', 'win32', false))).toBe('');
    const linux = await render(snapshot('attached', 'linux', false));
    expect(linux).toContain('Local prerequisites ready');
    expect(linux).not.toContain('rclone');
    expect(await render(snapshot('attached', 'linux', true))).toBe(linux);
  });
});
