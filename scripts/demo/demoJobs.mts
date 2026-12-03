import type { DemoRcMethods } from './demoRcData.mts';

const JOB_DURATION_MS = 500;

export function createDemoJobs(executeId: string) {
  const jobs = new Map<number, { stopped: boolean; started: number; work: () => void; success?: boolean; error?: string }>();
  let nextJob = 0;

  function run(queued: boolean, work: () => void) {
    if (!queued) { work(); return {}; }
    const jobid = ++nextJob;
    jobs.set(jobid, { started: Date.now(), stopped: false, work });
    return { jobid, executeId };
  }

  function jobStatus(id: unknown) {
    if (typeof id !== 'number') throw new Error('Expected a job ID.');
    const job = jobs.get(id);
    if (!job) throw new Error('Unknown job.');
    if (job.success === undefined && (job.stopped || Date.now() - job.started >= JOB_DURATION_MS)) {
      try {
        if (!job.stopped) job.work();
        job.success = !job.stopped;
      } catch (error) {
        job.success = false;
        job.error = error instanceof Error ? error.message : 'Demo job failed.';
      }
    }
    const error = job.stopped ? 'job stopped' : job.error ?? '';
    return { id, executeId, finished: job.success !== undefined, success: job.success ?? false, error };
  }

  const methods: DemoRcMethods = {
    '/job/list': () => ({ executeId, jobids: [...jobs.keys()] }),
    '/job/status': ({ jobid }) => jobStatus(jobid),
    '/job/stop': ({ jobid }) => {
      const status = jobStatus(jobid);
      if (!status.finished) jobs.get(status.id)!.stopped = true;
      return {};
    },
  };

  return { methods, run };
}
