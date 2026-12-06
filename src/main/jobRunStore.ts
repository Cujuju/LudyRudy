import { readFileSync } from 'node:fs';
import type { SyncJob, SyncJobRun } from '@shared/types';
import { writeFileAtomic } from './settingsStore';

export interface PersistedRun {
  configId: string;
  sessionId: string;
  managed: boolean;
  job: SyncJob;
  run: SyncJobRun;
  stopRequested: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPersistedRun(value: unknown): value is PersistedRun {
  if (!isRecord(value)) return false;
  const { configId, sessionId, managed, job, run, stopRequested } = value;
  return typeof configId === 'string' && configId.length > 0
    && typeof sessionId === 'string' && sessionId.length > 0
    && typeof managed === 'boolean' && typeof stopRequested === 'boolean'
    && isRecord(job) && job.configId === configId && typeof job.id === 'string' && typeof job.name === 'string'
    && (job.mode === 'copy' || job.mode === 'sync')
    && typeof job.source === 'string' && typeof job.destination === 'string'
    && Array.isArray(job.excludes) && job.excludes.every((rule) => typeof rule === 'string')
    && typeof job.dryRunDefault === 'boolean' && typeof job.enabled === 'boolean'
    && isRecord(run) && run.jobId === job.id && typeof run.runId === 'string'
    && typeof run.rcloneJobId === 'number' && Number.isSafeInteger(run.rcloneJobId) && run.rcloneJobId > 0
    && (run.state === 'running' || run.state === 'reconnecting')
    && typeof run.startedAt === 'string' && run.finishedAt === null
    && typeof run.dryRun === 'boolean' && (run.error === null || typeof run.error === 'string');
}

export function openJobRunStore(file: string): { load(): PersistedRun[]; save(runs: PersistedRun[]): void } {
  return {
    load() {
      try {
        const runs: unknown = JSON.parse(readFileSync(file, 'utf8'));
        return Array.isArray(runs) && runs.every(isPersistedRun) ? runs : [];
      } catch {
        return [];
      }
    },
    save(runs) {
      try {
        writeFileAtomic(file, JSON.stringify(runs));
      } catch (error) {
        console.error('[job-runs]', error instanceof Error ? error.message : String(error));
      }
    },
  };
}
