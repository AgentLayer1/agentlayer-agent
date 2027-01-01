import { z } from 'zod';

/**
 * One check as `gh pr checks --json` prints it, so the fallback's rows read the same as the command's.
 */
export const CheckRowSchema = z.object({
  name: z.string(),
  state: z.string(),
  // gh names the buckets pass, fail, pending, skipping and cancel; any other it adds still reads.
  bucket: z.string(),
  link: z.string(),
  workflow: z.string(),
  event: z.string(),
  startedAt: z.string(),
  completedAt: z.string(),
  description: z.string()
});

export type CheckRow = z.infer<typeof CheckRowSchema>;

export const ActionsRunsSchema = z.object({
  workflow_runs: z.array(z.object({ id: z.number(), workflow_id: z.number(), name: z.string().nullish(), event: z.string() }))
});

type ActionsRun = z.infer<typeof ActionsRunsSchema>['workflow_runs'][number];

export const ActionsJobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullish(),
      html_url: z.string().nullish(),
      started_at: z.string().nullish(),
      completed_at: z.string().nullish()
    })
  )
});

type ActionsJobs = z.infer<typeof ActionsJobsSchema>['jobs'];

export const CommitStatusSchema = z.object({
  statuses: z.array(
    z.object({
      context: z.string(),
      state: z.string(),
      target_url: z.string().nullish(),
      description: z.string().nullish(),
      created_at: z.string().nullish(),
      updated_at: z.string().nullish()
    })
  )
});

/**
 * Whether GitHub refused a check run to the token. A fine-grained token can't be given the Checks permission, so it is
 * refused one whatever else it holds, and every PR on a repo whose CI posts check runs fails `gh pr checks`.
 */
export const refusesCheckRuns = (message: string): boolean =>
  /Resource not accessible by personal access token/.test(message) && /statusCheckRollup|check-runs|CheckRun/.test(message);

/**
 * Whether `gh pr checks` failed only because the pull request has no checks at all, so none fail.
 */
export const reportsNoChecks = (message: string): boolean => /no checks reported/i.test(message);

/**
 * The bucket `gh pr checks` puts a state in, by the same rule.
 */
export const bucketOf = (state: string): 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel' => {
  const upper = state.toUpperCase();
  if (upper === 'SUCCESS') {
    return 'pass';
  }
  if (upper === 'SKIPPED' || upper === 'NEUTRAL') {
    return 'skipping';
  }
  if (['ERROR', 'FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(upper)) {
    return 'fail';
  }
  return upper === 'CANCELLED' ? 'cancel' : 'pending';
};

/**
 * One Actions run's jobs as check rows: each job is the check run Actions posted for it.
 */
export const jobChecks = (run: ActionsRun, jobs: ActionsJobs): CheckRow[] =>
  jobs.map((job) => {
    const state = (job.conclusion ?? job.status).toUpperCase();
    return {
      name: job.name,
      state,
      bucket: bucketOf(state),
      link: job.html_url ?? '',
      workflow: run.name ?? '',
      event: run.event,
      startedAt: job.started_at ?? '',
      completedAt: job.completed_at ?? '',
      description: ''
    };
  });

/**
 * The checks of a commit's Actions runs, which GitHub lists newest first. A job gives way only to one of the same name
 * in a later run of its workflow for the same event: a later run that hasn't started its jobs, or skipped them, says
 * nothing about a failure before it.
 */
export const latestChecks = (runs: readonly { run: ActionsRun; jobs: ActionsJobs }[]): CheckRow[] =>
  runs.flatMap(({ run, jobs }, index) => {
    const later = runs
      .slice(0, index)
      .filter((other) => other.run.workflow_id === run.workflow_id && other.run.event === run.event)
      .flatMap((other) => other.jobs.map((job) => job.name));
    return jobChecks(
      run,
      jobs.filter((job) => !later.includes(job.name))
    );
  });

/**
 * A commit's statuses as check rows; a status has no workflow or event.
 */
export const statusChecks = (statuses: z.infer<typeof CommitStatusSchema>['statuses']): CheckRow[] =>
  statuses.map((status) => {
    const state = status.state.toUpperCase();
    return {
      name: status.context,
      state,
      bucket: bucketOf(state),
      link: status.target_url ?? '',
      workflow: '',
      event: '',
      startedAt: status.created_at ?? '',
      completedAt: state === 'PENDING' ? '' : (status.updated_at ?? ''),
      description: status.description ?? ''
    };
  });
