import { describe, expect, test } from 'bun:test';
import { bucketOf, jobChecks, latestChecks, refusesCheckRuns, reportsNoChecks, statusChecks } from '@/github/checks';

describe('checks without check runs', () => {
  test('a refused check run is told apart from any other refusal', () => {
    const refused =
      'GITHUB_TOKEN_ACME may not do this on acme/app. GitHub said: GraphQL: Resource not accessible by personal access token (node.statusCheckRollup.nodes.0.commit.statusCheckRollup)';
    expect(refusesCheckRuns(refused)).toBe(true);
    expect(refusesCheckRuns('GitHub said: Resource not accessible by personal access token (repository.pullRequest)')).toBe(false);
    expect(refusesCheckRuns('gh pr failed: no checks reported on the branch')).toBe(false);
  });

  test('a pull request with no checks is told apart from a read that failed', () => {
    expect(reportsNoChecks("no checks reported on the 'ada/x' branch")).toBe(true);
    expect(reportsNoChecks('HTTP 403: Resource not accessible')).toBe(false);
  });

  test('states fall in the buckets gh pr checks uses', () => {
    expect(['success', 'skipped', 'neutral', 'failure', 'timed_out', 'cancelled', 'in_progress', 'queued'].map(bucketOf)).toEqual([
      'pass',
      'skipping',
      'skipping',
      'fail',
      'fail',
      'cancel',
      'pending',
      'pending'
    ]);
  });

  test("each Actions job is a row under its run's workflow, and a running one reads pending", () => {
    const rows = [
      ...jobChecks({ id: 1, workflow_id: 10, name: 'CI', event: 'pull_request' }, [
        { name: 'test', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/acme/app/actions/runs/1/job/9', started_at: 'a', completed_at: 'b' },
        { name: 'build', status: 'in_progress', conclusion: null }
      ]),
      ...jobChecks({ id: 2, workflow_id: 20, name: 'Lint', event: 'push' }, [{ name: 'eslint', status: 'completed', conclusion: 'success' }])
    ];
    expect(rows.map(({ name, workflow, event, bucket }) => [name, workflow, event, bucket])).toEqual([
      ['test', 'CI', 'pull_request', 'fail'],
      ['build', 'CI', 'pull_request', 'pending'],
      ['eslint', 'Lint', 'push', 'pass']
    ]);
    expect(rows[0]?.link).toBe('https://github.com/acme/app/actions/runs/1/job/9');
  });

  test('a job gives way only to its own later run, by workflow, event and name', () => {
    const run = (workflow_id: number, event: string, jobs: [string, string][]) => ({
      run: { id: 1, workflow_id, name: 'CI', event },
      jobs: jobs.map(([name, conclusion]) => ({ name, status: 'completed', conclusion }))
    });
    const shown = (...runs: ReturnType<typeof run>[]) => latestChecks(runs).map(({ name, bucket }) => `${name} ${bucket}`);
    const failed = run(10, 'pull_request', [['test', 'failure']]);
    expect(shown(run(10, 'pull_request', [['test', 'success']]), failed)).toEqual(['test pass']);
    expect(shown(run(20, 'pull_request', [['test', 'success']]), failed)).toEqual(['test pass', 'test fail']);
    expect(shown(run(10, 'push', [['test', 'success']]), failed)).toEqual(['test pass', 'test fail']);
    expect(shown(run(10, 'pull_request', []), failed), 'a run with no jobs yet hides nothing').toEqual(['test fail']);
    const twice: [string, string][] = [
      ['test', 'success'],
      ['test', 'failure']
    ];
    expect(shown(run(10, 'pull_request', twice)), 'two jobs of one run may share a name').toEqual(['test pass', 'test fail']);
  });

  test('a commit status keeps its description and has no workflow; a pending one has no end', () => {
    const rows = statusChecks([
      { context: 'deploy/preview', state: 'success', target_url: 'https://preview.acme.example', description: 'Ready', created_at: 'a', updated_at: 'b' },
      { context: 'coverage', state: 'pending', created_at: 'c', updated_at: 'd' }
    ]);
    expect(rows.map(({ name, bucket, workflow, description, completedAt }) => [name, bucket, workflow, description, completedAt])).toEqual([
      ['deploy/preview', 'pass', '', 'Ready', 'b'],
      ['coverage', 'pending', '', '', '']
    ]);
  });
});
