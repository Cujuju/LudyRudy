import { resolve } from 'node:path';
import { binaryName, downloadRclone, hostTarget, RCLONE_TARGETS, rcloneRelease } from '../src/main/rcloneRelease.ts';

// The daemon contract suite runs against a known release.
const VERSION = '1.76.1';
const target = process.argv[2] ?? hostTarget;
if (process.argv.length > 3 || (target !== 'all' && !Object.hasOwn(RCLONE_TARGETS, target))) {
  throw new Error(`Usage: pnpm rclone:fetch [${Object.keys(RCLONE_TARGETS).join('|')}|all]`);
}

const release = await rcloneRelease({ tag: 'v' + VERSION, githubToken: process.env.GITHUB_TOKEN });
for (const key of target === 'all' ? Object.keys(RCLONE_TARGETS) : [target]) {
  const file = resolve(import.meta.dirname, '../resources/bin', key, binaryName(key));
  await downloadRclone(release, key, file);
  console.log(`rclone ${release.version}: verified and extracted ${key}`);
}
