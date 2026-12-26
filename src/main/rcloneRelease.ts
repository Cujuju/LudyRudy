import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { parseStableSemver } from './rcloneVersion.ts';

export const RCLONE_TARGETS: Record<string, string> = {
  'darwin-arm64': 'osx-arm64', 'darwin-x64': 'osx-amd64', 'win32-x64': 'windows-amd64', 'linux-x64': 'linux-amd64',
};
export const hostTarget = `${process.platform}-${process.arch}`;
export const binaryName = (target = hostTarget) => target.startsWith('win32-') ? 'rclone.exe' : 'rclone';

const RELEASE_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const EXTRACT_TIMEOUT_MS = 30_000;
// Allow 600 ms of Node's linear backoff for temporary file locks.
const CLEANUP_RETRIES = 3;
const RELEASES = 'https://api.github.com/repos/rclone/rclone/releases';
const LATEST_SUMS = 'https://github.com/rclone/rclone/releases/latest/download/SHA256SUMS';
const VERSIONED_SUMS = /^https:\/\/github\.com\/rclone\/rclone\/releases\/download\/(v[\d.]+)\/SHA256SUMS$/;
const ASSET_PREFIX = 'https://release-assets.githubusercontent.com/github-production-release-asset/';
const INVALID_RELEASE = 'Could not verify the stable rclone release.';

interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; digest: string }[];
}

function checkStatus(response: Response, url: string) {
  if (!response.ok) throw new Error(`Could not download from ${new URL(url).hostname} (HTTP ${response.status}).`);
}

// GitHub serves release assets separately from the rate-limited REST API.
async function releaseChecksums() {
  const signal = AbortSignal.timeout(RELEASE_TIMEOUT_MS);
  async function location(url: string) {
    const response = await fetch(url, { redirect: 'manual', signal });
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (response.status !== 302 || !next) throw new Error(INVALID_RELEASE);
    return next;
  }
  const versioned = await location(LATEST_SUMS);
  const version = VERSIONED_SUMS.exec(versioned)?.[1];
  if (!version || !parseStableSemver(version)) throw new Error(INVALID_RELEASE);
  const asset = await location(versioned);
  if (!asset.startsWith(ASSET_PREFIX)) throw new Error(INVALID_RELEASE);
  const response = await fetch(asset, { redirect: 'error', signal });
  checkStatus(response, asset);
  const name = `rclone-${version}-${RCLONE_TARGETS[hostTarget]}.zip`;
  const suffix = '  ' + name;
  const matches = (await response.text()).split(/\r?\n/).filter(line => line.endsWith(suffix));
  const hash = matches[0]?.slice(0, -suffix.length);
  if (matches.length !== 1 || !hash || !/^[a-f0-9]{64}$/.test(hash)) throw new Error(INVALID_RELEASE);
  return { version, assets: [{ name, digest: 'sha256:' + hash }] };
}

export async function rcloneRelease(pinned?: { tag: string; githubToken?: string }) {
  const tag = pinned?.tag;
  const headers = pinned?.githubToken ? { Authorization: 'Bearer ' + pinned.githubToken } : undefined;
  const url = `${RELEASES}/${tag ? 'tags/' + tag : 'latest'}`;
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS) });
  const throttled = response.status === 429 || (response.status === 403 &&
    (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')));
  if (!pinned && throttled) {
    await response.body?.cancel();
    console.warn('[rclone] GitHub API rate limit reached. Checking the latest release SHA256SUMS.');
    return releaseChecksums();
  }
  checkStatus(response, url);
  const release = await response.json() as Release;
  const version = release.tag_name;
  if (release.draft !== false || release.prerelease !== false || typeof version !== 'string'
    || !version.startsWith('v') || !parseStableSemver(version) || (tag && tag !== version)) {
    throw new Error(INVALID_RELEASE);
  }
  return { version, assets: release.assets };
}

export async function downloadRclone(
  release: Awaited<ReturnType<typeof rcloneRelease>>, target: string, destination: string,
  verify?: (path: string) => Promise<string | null>,
) {
  if (!Object.hasOwn(RCLONE_TARGETS, target)) throw new Error(`Unsupported rclone target: ${target}`);
  const base = `rclone-${release.version}-${RCLONE_TARGETS[target]}`;
  const zip = base + '.zip';
  const digest = release.assets.find((asset) => asset.name === zip)?.digest;
  if (!digest || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Missing SHA-256 for ${zip}.`);
  const url = `https://downloads.rclone.org/${release.version}/${zip}`;
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  checkStatus(response, url);
  const bytes = Buffer.from(await response.arrayBuffer());
  if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error('rclone download failed SHA-256 verification.');
  }

  const dir = dirname(destination);
  await mkdir(dir, { recursive: true });
  const scratch = await mkdtemp(join(dir, '.install-'));
  try {
    const archive = join(scratch, zip);
    await writeFile(archive, bytes);
    const member = `${base}/${binaryName(target)}`;
    const windows = process.platform === 'win32';
    const tool = windows ? join(process.env.SystemRoot!, 'System32', 'tar.exe') : '/usr/bin/unzip';
    const args = windows ? ['-xf', archive, '--strip-components', '1', member] : ['-j', archive, member];
    await promisify(execFile)(tool, args, { cwd: scratch, windowsHide: true, timeout: EXTRACT_TIMEOUT_MS });
    const staged = join(scratch, binaryName(target));
    await chmod(staged, 0o755);
    if (verify && await verify(staged) !== release.version) throw new Error('The downloaded rclone did not report the expected version.');
    await rename(staged, destination);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: CLEANUP_RETRIES })
      .catch((error) => console.warn('[rclone] Could not remove installation files', error));
  }
}
