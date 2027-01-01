import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUNTIME_DIR, pluginName } from '../../../src/shared/naming';
import { selfReviewDue } from './self-review-due';

const TODAY = '2026-10-31';
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('selfReviewDue', () => {
  test('the brain pass is monthly, and a never-reviewed home waits until its oldest session is a month old', () => {
    expect(selfReviewDue({ brainLastRun: '2026-10-01' }, TODAY, null, '2026-01-01')?.invoke).toBe('self-review brain');
    expect(selfReviewDue({ brainLastRun: '2026-10-02' }, TODAY, null, '2026-01-01')).toBeNull();
    expect(selfReviewDue({}, TODAY, null, '2026-10-01')?.invoke).toBe('self-review brain');
    expect(selfReviewDue({}, TODAY, null, '2026-10-02')).toBeNull();
    expect(selfReviewDue({}, TODAY, null, null)).toBeNull();
  });

  test('the rules pass keeps its feedback rule, and both due runs the whole review', () => {
    expect(selfReviewDue({ brainLastRun: TODAY, lastRun: '2026-10-17' }, TODAY, '2026-10-20', null)?.invoke).toBe(
      'self-review rules'
    );
    expect(selfReviewDue({ brainLastRun: TODAY, lastRun: '2026-10-18' }, TODAY, '2026-10-20', null)).toBeNull();
    expect(selfReviewDue({ brainLastRun: '2026-09-01', lastRun: '2026-09-01' }, TODAY, null, null)?.invoke).toBe(
      'self-review'
    );
  });

  test('the rules pass is also due a week after its last run when the loaded files slip, and says why', () => {
    const recent = { brainLastRun: TODAY, lastRun: '2026-10-24' };
    const slipped = { findings: 5, overBudget: false };
    expect(selfReviewDue(recent, TODAY, null, null, slipped)).toEqual({
      invoke: 'self-review rules',
      label: 'Self-review (rules pass): 5 lines duplicated, out of date or buried in detail',
      lastRun: '2026-10-24'
    });
    expect(selfReviewDue(recent, TODAY, null, null, { findings: 0, overBudget: true })?.label).toBe(
      'Self-review (rules pass): the brain is over its budget'
    );
    expect(selfReviewDue(recent, TODAY, null, null, { findings: 4, overBudget: false }), 'below the threshold').toBeNull();
    expect(selfReviewDue({ ...recent, lastRun: '2026-10-25' }, TODAY, null, null, slipped), 'inside the week').toBeNull();
    expect(selfReviewDue({ ...recent, snoozeUntil: '2026-11-01' }, TODAY, null, null, slipped), 'snoozed').toBeNull();
    expect(selfReviewDue({ brainLastRun: TODAY }, TODAY, null, null, slipped), 'a home never reviewed').toBeNull();
  });

  test('tomorrow holds it off for a day, a skip for a month, and two skips in a row show in the label', () => {
    const overdue = { brainLastRun: '2026-08-01' };
    expect(selfReviewDue({ ...overdue, snoozeUntil: '2026-11-01' }, TODAY, null, null)).toBeNull();
    expect(selfReviewDue({ ...overdue, snoozeUntil: TODAY }, TODAY, null, null)).not.toBeNull();
    expect(selfReviewDue({ ...overdue, skippedOn: '2026-10-02' }, TODAY, null, null)).toBeNull();
    expect(selfReviewDue({ ...overdue, skippedOn: '2026-10-01', skips: 2 }, TODAY, null, null)?.label).toBe(
      'Self-review (brain pass), skipped 2 times in a row'
    );
  });
});

test("goals roll into January in the agent's zone while the ISO week still belongs to December", () => {
  const root = mkdtempSync(join(tmpdir(), 'goals-cadence-'));
  dirs.push(root);
  const state = join(root, RUNTIME_DIR);
  mkdirSync(state);
  writeFileSync(join(state, 'version.json'), JSON.stringify({ plugin: pluginName() }));
  const day = '2026-12-31';
  writeFileSync(join(state, 'cadence.json'), JSON.stringify({ 'goals-week': day, 'goals-month': day, 'goals-year': day }));
  const script = `import { setSystemTime } from 'bun:test';
    setSystemTime(new Date('2026-12-31T16:00:00Z'));
    await import('./cadence.ts');`;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: import.meta.dir,
    env: { ...process.env, TZ: 'UTC', AGENT_TIMEZONE: 'Asia/Kuala_Lumpur', AGENT_HOME: root },
    encoding: 'utf8'
  });
  expect(result.status, result.stderr).toBe(0);
  const due: { invoke: string }[] = JSON.parse(result.stdout);
  expect(due.map((item) => item.invoke).filter((name) => name.startsWith('goals '))).toEqual(['goals month', 'goals year']);
});

describe('review-defer', () => {
  const run = (choice: string, seed = JSON.stringify({ lastRun: '2026-09-23', skips: 1 })) => {
    const root = mkdtempSync(join(tmpdir(), 'review-defer-'));
    dirs.push(root);
    mkdirSync(join(root, RUNTIME_DIR), { recursive: true });
    writeFileSync(join(root, RUNTIME_DIR, 'version.json'), `${JSON.stringify({ plugin: pluginName() })}\n`);
    writeFileSync(join(root, RUNTIME_DIR, 'review.json'), seed);
    const proc = spawnSync(process.execPath, [join(import.meta.dir, 'review-defer.ts'), choice, '--today', TODAY], {
      env: { ...process.env, AGENT_HOME: root }
    });
    return {
      status: proc.status,
      review: readFileSync(join(root, RUNTIME_DIR, 'review.json'), 'utf8')
    };
  };

  test('tomorrow snoozes to the next day and skip counts, both keeping the other keys', () => {
    const parsed = (result: { status: number | null; review: string }) => ({
      ...result,
      review: JSON.parse(result.review)
    });
    expect(parsed(run('tomorrow'))).toEqual({
      status: 0,
      review: { lastRun: '2026-09-23', skips: 1, snoozeUntil: '2026-11-01' }
    });
    expect(parsed(run('skip'))).toEqual({ status: 0, review: { lastRun: '2026-09-23', skips: 2, skippedOn: TODAY } });
  });

  test('a damaged watermark is refused and left exactly as it was', () => {
    expect(run('tomorrow', '{ "lastRun": ')).toEqual({ status: 1, review: '{ "lastRun": ' });
  });
});
