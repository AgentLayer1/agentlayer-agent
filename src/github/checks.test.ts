import { describe, expect, test } from 'bun:test';
import { actionsChecks, bucketOf, refusesCheckRuns, statusChecks } from '@/github/checks';

describe('checks without check runs', () => {
  test('a refused check run is told apart from any other refusal', () => {
    const refused =
      'GITHUB_TOKEN_ACME may not do this on acme/app. GitHub said: GraphQL: Resource not accessible by personal access token (node.statusCheckRollup.nodes.0.commit.statusCheckRollup)';
    expect(refusesCheckRuns(refused)).toBe(true);
    expect(refusesCheckRuns('GitHub said: Resource not accessible by personal access token (repository.pullRequest)')).toBe(false);
    expect(refusesCheckRuns('gh pr failed: no checks reported on the branch')).toBe(false);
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
    const runs = [
      { id: 1, name: 'CI', event: 'pull_request' },
      { id: 2, name: 'Lint', event: 'push' }
    ];
    const jobs = [
      [
        { name: 'test', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/acme/app/actions/runs/1/job/9', started_at: 'a', completed_at: 'b' },
        { name: 'build', status: 'in_progress', conclusion: null }
      ],
      [{ name: 'eslint', status: 'completed', conclusion: 'success' }]
    ];
    expect(actionsChecks(runs, jobs).map(({ name, workflow, event, bucket }) => [name, workflow, event, bucket])).toEqual([
      ['test', 'CI', 'pull_request', 'fail'],
      ['build', 'CI', 'pull_request', 'pending'],
      ['eslint', 'Lint', 'push', 'pass']
    ]);
    expect(actionsChecks(runs, jobs)[0]?.link).toBe('https://github.com/acme/app/actions/runs/1/job/9');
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
