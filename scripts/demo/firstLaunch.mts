import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppSnapshot } from '../../src/shared/ipc';
import { binaryName, hostTarget } from '../../src/main/rcloneRelease.ts';
import { Cdp, freePort, until } from '@cujuju/electron-demo-screenshots';
import { removeProfile } from './launch.mts';

// Allow the release lookup, archive download, extraction and daemon startup to finish.
const PROVISION_TIMEOUT_MS = 210_000;
const executable = resolve(process.argv[2]!);

async function launch(profile: string) {
  const port = await freePort();
  const args = [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`];
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  const child = spawn(executable, args, { stdio: 'inherit' });
  const exited = once(child, 'exit');
  const abort = () => child.exitCode === null && !child.signalCode ? null : 'App exited';
  let page: Cdp | undefined;
  try {
    page = await Cdp.mainWindow(port, abort);
    const renderer = page;
    const { daemon, prereqs } = await until('managed rclone', async () => {
      const snapshot = await renderer.eval<AppSnapshot>('window.api.initialize().then(x => x.snapshot)');
      return snapshot.daemon.state === 'running' || snapshot.daemon.error || snapshot.prereqs.rcloneUpdate?.state === 'error'
        ? snapshot : null;
    }, abort, PROVISION_TIMEOUT_MS);
    const update = prereqs.rcloneUpdate;
    if (update?.state === 'error') throw new Error(update.message);
    assert.equal(daemon.state, 'running', daemon.error ?? undefined);
    assert.equal(daemon.binarySource, 'managed');
    assert.ok(daemon.version);
    assert.equal(daemon.binaryPath, join(profile, 'rclone', hostTarget, daemon.version, binaryName()));
    return { version: daemon.version, update };
  } finally {
    if (page) {
      await page.eval('window.api.stopDaemon()').catch(() => undefined);
      page.close();
    }
    child.kill();
    await exited;
  }
}

const profile = await mkdtemp(join(tmpdir(), 'ludyrudy-first-launch-'));
try {
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ updates: { autoCheck: false } }));
  const first = await launch(profile);
  assert.deepEqual(first.update, { state: 'installed', version: first.version });
  const second = await launch(profile);
  assert.equal(second.update, undefined);
  assert.equal(second.version, first.version);
  console.log(`First launch installed rclone ${first.version}. Second launch reused it.`);
} finally {
  await removeProfile(profile);
}
