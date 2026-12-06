import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const launcher = join(import.meta.dirname, 'dev-launch.ps1');
const launchTimeoutMs = 30_000;

function launch(skip: () => void, ...args: string[]) {
  const project = mkdtempSync(join(tmpdir(), 'dev-launch-'));
  try {
    writeFileSync(join(project, 'pnpm-lock.yaml'), '');
    writeFileSync(join(project, 'pnpm.cmd'), '@node "%~dp0argv.js" %*');
    writeFileSync(join(project, 'argv.js'), `
      const result = { argv: process.argv.slice(2), env: process.env.PROBE_ENV };
      require('node:fs').writeFileSync(require('node:path').join(__dirname, 'result.json'), JSON.stringify(result));
    `);
    const env: NodeJS.ProcessEnv = { ...process.env, TEMP: project };
    for (const key of Object.keys(env)) {
      if (/^(NoDefaultCurrentDirectoryInExePath|PROBE_ENV)$/i.test(key)) delete env[key];
    }
    execFileSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher,
      '-Project', project, '-Name', basename(project), ...args,
    ], { env, timeout: launchTimeoutMs, windowsHide: true });
    return JSON.parse(readFileSync(join(project, 'result.json'), 'utf8'));
  } catch (error) {
    if (error instanceof Error && 'stderr' in error && String(error.stderr).includes(' from non-interactive desktop ')) {
      skip();
    }
    throw error;
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== 'win32')('Windows dev launcher', { timeout: launchTimeoutMs }, () => {
  it('preserves a plain run argument containing a comma and a space', ({ skip }) => {
    expect(launch(skip, '-RunArgs', '--label=a,b c')).toEqual({ argv: ['--label=a,b c'] });
  });

  it('preserves argument and environment entries from a launch request', ({ skip }) => {
    const request = { RunArgs: ['dev', '--label=a,b c'], DefaultEnv: ['PROBE_ENV=x,y z'] };
    const encoded = Buffer.from(JSON.stringify(request), 'utf8').toString('base64');
    expect(launch(skip, '-LaunchRequest', encoded)).toEqual({ argv: ['dev', '--label=a,b c'], env: 'x,y z' });
  });
});
