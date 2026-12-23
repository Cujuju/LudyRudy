import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { managedBinary, resolveRclone } from './paths';
import { installRclone, needsRcloneInstall } from './rcloneInstaller';
import { binaryName, downloadRclone, hostTarget, rcloneRelease, RCLONE_TARGETS } from './rcloneRelease';

let directory: string;
let daemon: { binaryPath?: string; endpoint?: string };
vi.mock('electron', () => ({ app: { getPath: () => directory } }));
vi.mock('./settingsStore', () => ({ getSettings: () => ({ daemon }) }));
const request = vi.fn<typeof fetch>();

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ludyrudy-rclone-path-'));
  daemon = {};
  vi.stubEnv('PATH', join(directory, 'system'));
  vi.stubGlobal('fetch', request.mockReset());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

async function executable(path: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '', { mode: 0o755 });
}

it('resolves explicit overrides, the newest complete managed release, then PATH', async () => {
  expect(needsRcloneInstall()).toBe(true);
  const system = join(directory, 'system', binaryName());
  await executable(system);
  expect(resolveRclone('')).toEqual({ binarySource: 'path', binaryPath: system });
  expect(needsRcloneInstall()).toBe(true);
  await executable(managedBinary('v1.9.0'));
  await executable(managedBinary('v1.10.0'));
  await executable(managedBinary('v2.0.0-beta'));
  await mkdir(dirname(managedBinary('v3.0.0')));
  expect(resolveRclone('')).toEqual({ binarySource: 'managed', binaryPath: managedBinary('v1.10.0') });
  expect(resolveRclone(system)).toEqual({ binarySource: 'override', binaryPath: system });
  expect(resolveRclone(join(directory, 'missing'))).toEqual({ binarySource: 'missing', binaryPath: null });
});

it.each(['override', 'endpoint', 'cli'])('skips installation and rejects updates for %s', async (source) => {
  if (source === 'override') daemon.binaryPath = join(directory, 'custom');
  if (source === 'endpoint') daemon.endpoint = 'http://localhost:1234';
  if (source === 'cli') vi.stubGlobal('process', { ...process, argv: ['--rclone-endpoint=http://localhost:1234'] });
  expect(needsRcloneInstall()).toBe(false);
  await expect(installRclone(vi.fn())).rejects.toThrow('Only the LudyRudy copy');
  expect(request).not.toHaveBeenCalled();
});

function release(version: string) {
  const name = `rclone-${version}-${RCLONE_TARGETS[hostTarget]}.zip`;
  request.mockResolvedValueOnce(Response.json({
    tag_name: version, prerelease: false, draft: false, assets: [{ name, digest: 'sha256:' + 'a'.repeat(64) }],
  }));
}

it('authenticates only the pinned GitHub lookup, never the archive or app lookup', async () => {
  const githubToken = crypto.randomUUID();
  vi.stubEnv('GITHUB_TOKEN', githubToken);
  const tag = 'v1.10.0';
  release(tag);
  const pinned = await rcloneRelease({ tag, githubToken });
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(downloadRclone(pinned, hostTarget, managedBinary(tag))).rejects.toThrow('HTTP 503');
  release(tag);
  await rcloneRelease();
  const requests = request.mock.calls.map(([url, init]) => new Request(url, init));
  expect(requests[0]?.url).toBe(`https://api.github.com/repos/rclone/rclone/releases/tags/${tag}`);
  expect(requests[0]?.redirect).toBe('error');
  expect(requests.map(req => req.headers.get('authorization'))).toEqual([`Bearer ${githubToken}`, null, null]);
});

it('reuses the installation offline at launch and refuses a downgrade on update', async () => {
  await executable(managedBinary('v1.10.0'));
  expect(needsRcloneInstall()).toBe(false);
  expect(request).not.toHaveBeenCalled();
  release('v1.9.0');
  await expect(installRclone(vi.fn())).resolves.toEqual({ state: 'current', version: 'v1.10.0' });
  expect(request).toHaveBeenCalledTimes(1);
});

it('rejects a corrupted release before extraction and keeps the installed binary selected', async () => {
  await executable(managedBinary('v1.9.0'));
  release('v1.10.0');
  request.mockResolvedValueOnce(new Response('corrupt'));
  const report = vi.fn();
  await expect(installRclone(report)).rejects.toThrow('SHA-256 verification');
  expect(report.mock.calls).toEqual([[{ state: 'checking' }], [{ state: 'downloading' }]]);
  expect(resolveRclone('').binaryPath).toBe(managedBinary('v1.9.0'));
});
