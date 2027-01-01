import { describe, expect, test } from 'bun:test';
import { bucketOf, jobChecks, latestRuns, refusesCheckRuns, reportsNoChecks, statusChecks } from '@/github/checks';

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

  test('a later run replaces its own workflow only, never another one that shares its name, nor its run for another event', () => {
    const runs = [
      { id: 5, workflow_id: 10, name: 'CI', event: 'pull_request' },
      { id: 4, workflow_id: 20, name: 'CI', event: 'pull_request' },
      { id: 3, workflow_id: 10, name: 'CI', event: 'push' },
      { id: 2, workflow_id: 10, name: 'CI', event: 'pull_request' }
    ];
    expect(latestRuns(runs).map(({ id }) => id)).toEqual([5, 4, 3]);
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
