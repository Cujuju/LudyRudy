import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { LogLine } from '@shared/types';
import type { ConfigLease } from './configLock';
import { streamDaemonLogs } from './daemonLog';

const RC_ANNOUNCEMENT = /^Serving remote control on (http:\/\/127\.0\.0\.1:(\d+)\/)(?![\s\S])/;
const MAX_TCP_PORT = 65_535;

export interface ManagedProcess {
  child: ChildProcess;
  configPath: string;
  readonly endpoint: Promise<string | null>;
  readonly readyAbort: AbortController;
  finished: boolean;
  ready: boolean;
  closed: Promise<void>;
}

export function waitForExit(process: ManagedProcess, timeoutMs: number): Promise<void> {
  const timeout = new AbortController();
  return Promise.race([process.closed, delay(timeoutMs, undefined, { signal: timeout.signal })])
    .finally(() => timeout.abort());
}

export function launchManagedProcess(
  path: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  lease: ConfigLease,
  secrets: readonly string[],
  append: (entry: LogLine) => void,
  onClose: (process: ManagedProcess) => void,
): ManagedProcess {
  const child = spawn(path, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let resolveEndpoint!: (endpoint: string | null) => void;
  const endpoint = new Promise<string | null>((resolve) => { resolveEndpoint = resolve; });
  const process: ManagedProcess = {
    child, configPath: lease.configPath, endpoint, readyAbort: new AbortController(), finished: false, ready: false, closed: Promise.resolve(),
  };
  process.closed = new Promise((resolve) => {
    const finish = () => {
      if (process.finished) return;
      process.finished = true;
      process.readyAbort.abort();
      resolveEndpoint(null);
      resolve();
      try {
        onClose(process);
      } finally {
        try {
          lease.release();
        } catch { /* A later acquisition can retry lock removal. */ }
      }
    };
    child.once('close', finish);
    child.on('error', () => {
      if (child.pid === undefined) finish();
      append({ ts: new Date().toISOString(), level: 'error', source: 'app', message: 'Could not run the rclone process.' });
    });
  });
  const onMessage = (message: string) => {
    const match = RC_ANNOUNCEMENT.exec(message);
    if (!match) return;
    const port = Number(match[2]);
    if (port >= 1 && port <= MAX_TCP_PORT) resolveEndpoint(match[1]!);
  };
  streamDaemonLogs(child.stdout, append, secrets, onMessage);
  streamDaemonLogs(child.stderr, append, secrets, onMessage);
  return process;
}
