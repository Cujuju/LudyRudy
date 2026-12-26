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

const versioned = 'https://github.com/rclone/rclone/releases/download/v1.76.1/SHA256SUMS';
const asset = 'https://release-assets.githubusercontent.com/github-production-release-asset/17803236/file';
const archive = `rclone-v1.76.1-${RCLONE_TARGETS[hostTarget]}.zip`;
const checksum = 'a'.repeat(64) + '  ' + archive;
const throttled = () => new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } });

it('keeps plain denials and pinned release failures terminal', async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValueOnce(throttled());
  await expect(rcloneRelease()).rejects.toThrow('HTTP 403');
  await expect(rcloneRelease({ tag: 'v1.76.1', githubToken: crypto.randomUUID() })).rejects.toThrow('HTTP 403');
  expect(request).toHaveBeenCalledTimes(2);
});

it('uses the exact GitHub release checksum on throttling and still rejects corrupt downloads', async () => {
  vi.stubEnv('GITHUB_TOKEN', crypto.randomUUID());
  request.mockResolvedValueOnce(throttled())
    .mockResolvedValueOnce(Response.redirect(versioned))
    .mockResolvedValueOnce(Response.redirect(asset))
    .mockResolvedValueOnce(new Response(`Hash: SHA256\r\n\r\n${checksum}\r\n`))
    .mockResolvedValueOnce(new Response('corrupt'));
  await expect(installRclone(vi.fn())).rejects.toThrow('SHA-256 verification');
  const requests = request.mock.calls.map(([url, init]) => new Request(url, init));
  expect(requests.map(req => req.url)).toEqual([
    'https://api.github.com/repos/rclone/rclone/releases/latest',
    'https://github.com/rclone/rclone/releases/latest/download/SHA256SUMS',
    versioned, asset, 'https://downloads.rclone.org/v1.76.1/' + archive,
  ]);
  expect(requests.map(req => req.redirect)).toEqual(['error', 'manual', 'manual', 'error', 'error']);
  expect(requests.every(req => !req.headers.has('authorization'))).toBe(true);
  expect(needsRcloneInstall()).toBe(true);
});

it.each([
  [versioned.replace('v1.76.1', 'v1.76.1-beta'), asset, checksum, 2],
  [versioned.replace('rclone/rclone', 'other/project'), asset, checksum, 2],
  [versioned, asset.replace('.com/', '.com.example.org/'), checksum, 3],
  [versioned, asset, checksum.replace('v1.76.1', 'v1.76.0'), 4],
  [versioned, asset, checksum.slice(1), 4],
  [versioned, asset, checksum + '\n' + checksum, 4],
] as const)('rejects invalid release redirects and checksums #%#', async (url, location, body, count) => {
  request.mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.redirect(url))
    .mockResolvedValueOnce(Response.redirect(location))
    .mockResolvedValueOnce(new Response(body));
  await expect(rcloneRelease()).rejects.toThrow('Could not verify');
  expect(request).toHaveBeenCalledTimes(count);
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
