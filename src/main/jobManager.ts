import { randomUUID } from 'node:crypto';
import type { DesktopApi } from '@shared/ipc';
import type { DaemonScope, SyncJob, SyncJobRun } from '@shared/types';
import type { Notify } from './mountManager';
import { daemonPath, isDaemonAbsolute, isWindowsDrivePath } from './daemonPaths';
import { remoteFs, validRemoteName, type RcloneClient } from './rcloneClient';
import { fileSystemDiagnostic } from './rcloneErrors';
import type { RcloneSupervisor } from './rcloneSupervisor';

const RECENT_RUN_LIMIT = 50;
const SESSION_CHANGED = 'The rclone daemon restarted before the job result was known.';

interface JobContext extends Pick<RcloneSupervisor, 'client' | 'isCurrentClient' | 'verifyIdentity'> {
  platform: () => string | null;
  hasRemote: (name: string) => boolean;
  jobs: () => SyncJob[];
  save: (jobs: SyncJob[]) => void;
  notify: Notify;
  change: () => void;
}

interface ActiveRun {
  client: RcloneClient;
  sessionId: string;
  job: SyncJob;
  run: SyncJobRun;
  stopRequested: boolean;
}

function normalizeTarget(target: unknown, platform: string | null, hasRemote: JobContext['hasRemote']): string {
  if (typeof target !== 'string' || /[\r\n\0]/.test(target)) throw new Error('Invalid job path.');
  if (isDaemonAbsolute(target, platform)) {
    const paths = daemonPath(platform);
    const normalized = paths.normalize(target);
    return normalized === paths.parse(normalized).root || !normalized.endsWith(paths.sep) ? normalized : normalized.slice(0, -1);
  }
  const colon = target.indexOf(':');
  const remote = target.slice(0, colon);
  if (colon < 0 || !validRemoteName(remote, !platform || platform === 'win32')
    || (isWindowsDrivePath(target) && !hasRemote(remote))) {
    throw new Error('Use an absolute path on the daemon host or a configured remote path.');
  }
  return remoteFs(remote, target.slice(colon + 1));
}

export function openJobManager(context: JobContext) {
  const active = new Set<ActiveRun>();
  const starting = new Set<string>();
  let recent: SyncJobRun[] = [];
  let polling: Promise<void> | undefined;

  function jobFor(id: string): SyncJob {
    const job = context.jobs().find((entry) => entry.id === id);
    if (!job) throw new Error('Unknown sync job.');
    return job;
  }

  function complete(entry: ActiveRun, state: SyncJobRun['state'], error: string | null): void {
    if (!active.delete(entry)) return;
    entry.run = { ...entry.run, state, error, finishedAt: new Date().toISOString() };
    recent = [entry.run, ...recent].slice(0, RECENT_RUN_LIMIT);
    if (state === 'finished') context.notify('jobCompleted', 'Job completed', entry.job.name);
    if (state === 'failed') context.notify('jobFailed', 'Job failed', entry.job.name);
    context.change();
  }

  function checkCurrentClient(entry: ActiveRun): boolean {
    if (!active.has(entry)) return false;
    if (context.isCurrentClient(entry.client)) return true;
    complete(entry, 'unknown', 'The rclone connection ended before the job result was known.');
    return false;
  }

  function checkSession(entry: ActiveRun, sessionId: string | undefined): boolean {
    if (!checkCurrentClient(entry)) return false;
    if (!sessionId) throw new Error('Could not verify the rclone job session.');
    if (sessionId === entry.sessionId) return true;
    complete(entry, 'unknown', SESSION_CHANGED);
    return false;
  }

  async function pollRun(entry: ActiveRun): Promise<void> {
    if (!checkCurrentClient(entry)) return;
    let listed: boolean | undefined;
    try {
      const { executeId, jobids } = await entry.client.call('job/list');
      if (!checkSession(entry, executeId)) return;
      listed = jobids.includes(entry.run.rcloneJobId);
      const status = await entry.client.call('job/status', { jobid: entry.run.rcloneJobId });
      if (!checkSession(entry, status.executeId)) return;
      if (status.finished) {
        if (status.success) {
          if (entry.stopRequested) complete(entry, 'unknown', 'Stop was requested, but rclone reported success. Check the destination.');
          else complete(entry, 'finished', null);
        } else if (entry.stopRequested && /(?:^|: )(?:context canceled|job stopped)$/i.test(status.error ?? '')) {
          complete(entry, 'stopped', null);
        } else {
          complete(entry, 'failed', fileSystemDiagnostic(status.error) ?? 'rclone reported a job failure.');
        }
      } else if (entry.run.state === 'reconnecting') {
        entry.run = { ...entry.run, state: 'running', error: null };
        context.change();
      }
    } catch {
      if (!checkCurrentClient(entry)) return;
      if (listed === false) {
        complete(entry, 'unknown', 'rclone no longer has this job’s result.');
        return;
      }
      if (entry.run.state !== 'reconnecting') {
        entry.run = { ...entry.run, state: 'reconnecting', error: 'Waiting for rclone job status.' };
        context.change();
      }
    }
  }

  return {
    list: context.jobs,
    runs: () => [...[...active].reverse().map(({ run }) => run), ...recent],
    async save(draft: Parameters<DesktopApi['saveJob']>[1], verifiedConfigId?: string): Promise<SyncJob> {
      if (!draft || !['copy', 'sync'].includes(draft.mode) || typeof draft.name !== 'string' || !draft.name.trim()) throw new Error('Invalid sync job.');
      const platform = context.platform();
      const existing = draft.id !== undefined ? jobFor(draft.id) : undefined;
      const source = platform === null && existing?.source === draft.source ? existing.source
        : normalizeTarget(draft.source, platform, context.hasRemote);
      const destination = platform === null && existing?.destination === draft.destination ? existing.destination
        : normalizeTarget(draft.destination, platform, context.hasRemote);
      if (source === destination) throw new Error('The source and destination are the same.');
      const configId = existing ? existing.configId
        : verifiedConfigId ?? (await context.verifyIdentity()).configId;
      const job = { ...draft, id: draft.id ?? randomUUID(), configId, source, destination };
      context.save([...context.jobs().filter(({ id }) => id !== job.id), job]);
      return jobFor(job.id);
    },
    delete(id: string): void {
      jobFor(id);
      context.save(context.jobs().filter((job) => job.id !== id));
    },
    bind(id: string, configId: string): void {
      jobFor(id);
      context.save(context.jobs().map((job) => job.id === id ? { ...job, configId } : job));
    },
    async runJob(id: string, options?: { dryRun?: boolean }, identity?: DaemonScope): Promise<SyncJobRun> {
      const job = jobFor(id);
      if (!job.enabled) throw new Error('This sync job is disabled.');
      if (options?.dryRun !== undefined && typeof options.dryRun !== 'boolean') throw new Error('Invalid dry-run value.');
      const rc = context.client();
      if (starting.has(id)) throw new Error('This sync job is already running.');
      starting.add(id);
      try {
        const { configId, sessionId } = identity ?? await context.verifyIdentity();
        if (job.configId === null) throw new Error('Bind this job to the current rclone configuration first.');
        if (job.configId !== configId) throw new Error('This job belongs to a different rclone configuration.');
        if (!context.isCurrentClient(rc)) throw new Error('The rclone daemon changed.');
        if ([...active].some((entry) => entry.run.jobId === id && entry.client === rc && entry.sessionId === sessionId)) {
          throw new Error('This sync job is already running.');
        }
        const platform = context.platform();
        const srcFs = normalizeTarget(job.source, platform, context.hasRemote);
        const dstFs = normalizeTarget(job.destination, platform, context.hasRemote);
        if (srcFs === dstFs) throw new Error('The source and destination are the same.');
        const dryRun = options?.dryRun ?? job.dryRunDefault;
        const { jobid, executeId } = await rc.call(job.mode === 'sync' ? 'sync/sync' : 'sync/copy', {
          srcFs, dstFs, _async: true, _config: { DryRun: dryRun }, _filter: { ExcludeRule: job.excludes },
        });
        const run: SyncJobRun = { runId: randomUUID(), jobId: id, rcloneJobId: jobid, dryRun, state: 'running', startedAt: new Date().toISOString(), finishedAt: null, error: null };
        const entry = { job, run, client: rc, sessionId, stopRequested: false };
        active.add(entry);
        if (executeId && executeId !== sessionId) complete(entry, 'unknown', SESSION_CHANGED);
        else if (checkCurrentClient(entry)) context.change();
        return entry.run;
      } finally {
        starting.delete(id);
      }
    },
    async stopJob(runId: string): Promise<void> {
      const entry = [...active].find(({ run }) => run.runId === runId);
      if (!entry) throw new Error('Unknown running job.');
      if (!checkCurrentClient(entry)) return;
      const rc = entry.client;
      const session = await rc.call('job/list');
      if (!checkSession(entry, session.executeId)) return;
      const jobid = entry.run.rcloneJobId;
      const { executeId, finished } = await rc.call('job/status', { jobid });
      if (!checkSession(entry, executeId)) return;
      if (finished) {
        await pollRun(entry);
        return;
      }
      entry.stopRequested = true;
      try { await rc.call('job/stop', { jobid }); } catch (error) { entry.stopRequested = false; throw error; }
    },
    poll() {
      polling ??= Promise.all([...active].map(pollRun)).then(() => undefined).finally(() => { polling = undefined; });
      return polling;
    },
  };
}
