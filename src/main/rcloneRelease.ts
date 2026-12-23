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

interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; digest: string }[];
}

async function request(url: string, timeout: number, headers?: Record<string, string>) {
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`Could not download from ${new URL(url).hostname} (HTTP ${response.status}).`);
  return response;
}

export async function rcloneRelease(pinned?: { tag: string; githubToken?: string }) {
  const tag = pinned?.tag;
  const headers = pinned?.githubToken ? { Authorization: 'Bearer ' + pinned.githubToken } : undefined;
  const response = await request(`${RELEASES}/${tag ? 'tags/' + tag : 'latest'}`, RELEASE_TIMEOUT_MS, headers);
  const release = await response.json() as Release;
  const version = release.tag_name;
  if (release.draft !== false || release.prerelease !== false || typeof version !== 'string'
    || !version.startsWith('v') || !parseStableSemver(version) || (tag && tag !== version)) {
    throw new Error('Could not verify the stable rclone release.');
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
  const response = await request(`https://downloads.rclone.org/${release.version}/${zip}`, DOWNLOAD_TIMEOUT_MS);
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
