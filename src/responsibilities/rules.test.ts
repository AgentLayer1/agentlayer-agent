import { describe, expect, test } from 'bun:test';
import { applyRunEnd, EMPTY_STATE, mayRun, readOutcome, termOf, type ResponsibilityState } from '@/responsibilities/rules';
import { validate, type Agreement, type Fields } from '@/responsibilities/schema';

const agreementOf = (fields: Fields = {}): Agreement => {
  const loaded = validate(
    'my-prs',
    {
      title: 'Comments on my PRs',
      owns: 'Every comment gets an answer',
      status: 'active',
      schedule: 'every 2h',
      review: '2027-01-10',
      'done-when': 'Every thread answered',
      ...fields
    },
    'Do the job.',
    []
  );
  if (loaded.kind !== 'valid') {
    throw new Error(loaded.errors.join('; '));
  }
  return loaded.agreement;
};

const AT = '2026-12-10T09:00:00+08:00';
const DAY = '2026-12-10';
const run = (answer: string, at = AT) => ({ answer, at, day: at.slice(0, 10) });

describe('readOutcome', () => {
  test('reads the last line as its outcome, ignoring markdown emphasis', () => {
    expect(readOutcome('Work done.\n\n**changed: 2 threads answered on #412**')).toEqual({
      outcome: 'changed',
      text: '2 threads answered on #412'
    });
    expect(readOutcome('needs-you: push 2 commits on #412, then submit the pending review')).toEqual({
      outcome: 'needs-you',
      text: 'push 2 commits on #412, then submit the pending review'
    });
  });

  test('a run may end on an error line of its own, read as the error it names', () => {
    expect(readOutcome('The sweep hit a rate limit.\n\nerror: GitHub rate limit on acme/app')).toEqual({
      outcome: 'error',
      text: 'GitHub rate limit on acme/app'
    });
  });

  test('a missing or malformed line is an error that says what came back', () => {
    expect(readOutcome('').outcome).toBe('error');
    expect(readOutcome('All good, nothing to do').text).toContain('no outcome line; it ended: All good');
  });
});

describe('applyRunEnd', () => {
  test('on-change notifies a changed line once, not its repeat', () => {
    const agreement = agreementOf();
    const first = applyRunEnd(EMPTY_STATE, agreement, run('changed: 2 threads answered'));
    expect([first.notify, first.report]).toEqual([true, true]);
    const repeat = applyRunEnd(first.state, agreement, run('changed: 2 threads answered'));
    expect([repeat.notify, repeat.report]).toEqual([false, true]);
  });

  test('a card job notifies each new card, whatever its line said last time', () => {
    const loaded = validate(
      'pr-reviews',
      { title: 'T', owns: 'O', status: 'active', handler: 'check', schedule: 'every 1h', 'done-when': 'D' },
      'Runs the check.',
      []
    );
    if (loaded.kind !== 'valid') {
      throw new Error(loaded.errors.join('; '));
    }
    const first = applyRunEnd(EMPTY_STATE, loaded.agreement, run('changed: Review #12; 1 waiting: #12'));
    const pushed = applyRunEnd(first.state, loaded.agreement, run('changed: Review #12; 1 waiting: #12'));
    expect(pushed.notify).toBe(true);
    expect(applyRunEnd(pushed.state, loaded.agreement, run('quiet: 1 waiting: #12')).notify).toBe(false);
  });

  test('silent never notifies a change, always notifies every run, a quiet one included', () => {
    expect(applyRunEnd(EMPTY_STATE, agreementOf({ engage: 'silent' }), run('changed: x')).notify).toBe(false);
    const always = agreementOf({ engage: 'always' });
    const first = applyRunEnd(EMPTY_STATE, always, run('changed: x'));
    expect(applyRunEnd(first.state, always, run('changed: x')).notify).toBe(true);
    expect(applyRunEnd(first.state, always, run('quiet: nothing new')).notify, 'every run, as the operator was told').toBe(true);
    expect(applyRunEnd(first.state, agreementOf(), run('quiet: nothing new')).notify, 'on-change stays quiet').toBe(false);
  });

  test('needs-you and error always notify and report, even when silent', () => {
    const silent = agreementOf({ engage: 'silent' });
    expect(applyRunEnd(EMPTY_STATE, silent, run('needs-you: push 2 commits')).notify).toBe(true);
    expect(applyRunEnd(EMPTY_STATE, silent, run('garbled')).notify).toBe(true);
    expect(applyRunEnd(EMPTY_STATE, silent, run('garbled')).state.state).toBe('error');
  });

  test('quiet neither notifies nor reports', () => {
    const quiet = applyRunEnd(EMPTY_STATE, agreementOf(), run('quiet: nothing owed'));
    expect([quiet.notify, quiet.report, quiet.state.state]).toEqual([false, false, 'idle']);
  });

  test("a pilot's first run always reaches the operator, a later quiet one doesn't", () => {
    const pilot = agreementOf({ status: 'pilot' });
    const first = applyRunEnd(EMPTY_STATE, pilot, run('quiet: nothing owed'));
    expect(first.notify).toBe(true);
    expect(applyRunEnd(first.state, pilot, run('quiet: nothing owed')).notify).toBe(false);
    // Sent back to pilot after a change, its next run is a first run again; its history stays.
    const back = { ...first.state, pilotSince: '2026-12-10T10:00:00+08:00' };
    expect(applyRunEnd(back, pilot, run('quiet: nothing owed', '2026-12-10T11:00:00+08:00')).notify).toBe(true);
  });

  test("an interrupted run doesn't use up a pilot's first run", () => {
    const pilot = agreementOf({ status: 'pilot' });
    const cut = { ...EMPTY_STATE, history: [{ runId: 'r0', at: '2026-12-10T09:00:00+08:00', seconds: 5, outcome: 'interrupted' as const, line: 'the runner stopped mid-run' }] };
    expect(applyRunEnd(cut, pilot, run('quiet: nothing owed')).notify).toBe(true);
  });

  test('waiting stays silent and keeps its start while the reason is the same; a new reason restarts it', () => {
    const agreement = agreementOf({ 'stale-after': '3d' });
    const first = applyRunEnd(EMPTY_STATE, agreement, run('waiting: CI on #412'));
    expect([first.notify, first.report, first.state.state]).toEqual([false, false, 'waiting']);
    const later = applyRunEnd(first.state, agreement, run('waiting: CI on #412', '2026-12-11T09:00:00+08:00'));
    expect(later.state.waitingSince).toBe(AT);
    const other = applyRunEnd(later.state, agreement, run('waiting: author on #398', '2026-12-11T10:00:00+08:00'));
    expect(other.state.waitingSince).toBe('2026-12-11T10:00:00+08:00');
  });

  test('a wait past stale-after becomes needs-you, notifies, and says since when', () => {
    const agreement = agreementOf({ 'stale-after': '3d' });
    const first = applyRunEnd(EMPTY_STATE, agreement, run('waiting: CI on #412'));
    const stale = applyRunEnd(first.state, agreement, run('waiting: CI on #412', '2026-12-13T09:00:00+08:00'));
    expect(stale.state.state).toBe('needs-you');
    expect([stale.notify, stale.report]).toEqual([true, true]);
    expect(stale.line).toBe('still waiting on CI on #412 since 2026-12-10');
  });

  test('history keeps the newest 20 runs and today counts restart on a new day', () => {
    const agreement = agreementOf();
    const many = Array.from({ length: 25 }).reduce<ResponsibilityState>(
      (state) => applyRunEnd(state, agreement, run('quiet: nothing')).state,
      EMPTY_STATE
    );
    expect(many.history).toHaveLength(20);
    expect(many.runsToday).toBe(25);
    expect(applyRunEnd(many, agreement, run('quiet: nothing', '2026-12-11T09:00:00+08:00')).state.runsToday).toBe(1);
  });
});

describe('mayRun', () => {
  test('runs within both caps', () => {
    const agreement = agreementOf({ 'runs-per-day': 2 });
    const twice: ResponsibilityState = { ...EMPTY_STATE, day: DAY, runsToday: 2 };
    expect(mayRun(agreement, EMPTY_STATE, 0, 24, DAY)).toEqual({ ok: true });
    expect(mayRun(agreement, twice, 0, 24, DAY)).toEqual({ ok: false, skip: 'cap' });
    expect(mayRun(agreement, twice, 0, 24, '2026-12-11')).toEqual({ ok: true });
    expect(mayRun(agreement, EMPTY_STATE, 24, 24, DAY)).toEqual({ ok: false, skip: 'home-cap' });
  });
});

describe('termOf', () => {
  test('running until review, then review due, then paused a week after', () => {
    const agreement = agreementOf({ review: '2027-01-10' });
    expect(termOf(agreement, '2027-01-10')).toBe('running');
    expect(termOf(agreement, '2027-01-11')).toBe('review-due');
    expect(termOf(agreement, '2027-01-17')).toBe('pause-for-review');
  });

  test('ends the day after until', () => {
    const agreement = agreementOf({ until: '2026-12-12' });
    expect(termOf(agreement, '2026-12-12')).toBe('running');
    expect(termOf(agreement, '2026-12-13')).toBe('ended');
  });
});

describe('a watch', () => {
  const watch = agreementOf({ until: '2026-12-20', review: '' });

  test('retires itself on done:, and always says so; a job with no end date only reports a change', () => {
    const quiet = agreementOf({ until: '2026-12-20', review: '', engage: 'silent' });
    expect(applyRunEnd(EMPTY_STATE, quiet, run('done: the refund landed'))).toMatchObject({
      endsJob: 'retired',
      notify: true,
      report: true,
      line: 'the refund landed',
      state: { lastOutcome: 'changed', state: 'idle' }
    });
    const ongoing = applyRunEnd(EMPTY_STATE, agreementOf(), run('done: all answered'));
    expect([ongoing.endsJob, ongoing.state.lastOutcome]).toEqual([undefined, 'changed']);
  });

  const after = (answers: readonly string[], agreement = watch) =>
    answers.reduce<{ state: ResponsibilityState; ends: (string | undefined)[] }>(
      ({ state, ends }, answer) => {
        const end = applyRunEnd(state, agreement, run(answer));
        return { state: end.state, ends: [...ends, end.endsJob] };
      },
      { state: EMPTY_STATE, ends: [] }
    );

  test('pauses on its third failure in a row, says why, and gets three more once resumed', () => {
    const failed = after(Array.from({ length: 6 }, () => 'error: the site is down'));
    expect(failed.ends).toEqual([undefined, undefined, 'paused', undefined, undefined, 'paused']);
    expect(failed.state).toMatchObject({ state: 'needs-you', needs: 'paused after 3 failed runs in a row: the site is down' });
  });

  test('keeps its count straight past the history it keeps, lost runs between the failures included', () => {
    expect(after(Array.from({ length: 30 }, () => 'error: down')).ends.filter((end) => end === 'paused')).toHaveLength(10);
  });

  test('starts counting again after one good run, and a job that is no watch never pauses itself', () => {
    expect(after(['error: a', 'error: b', 'quiet: nothing yet', 'error: c', 'error: d']).ends.every((end) => end === undefined)).toBe(true);
    expect(after(['error: a', 'error: b', 'error: c', 'error: d'], agreementOf()).ends.every((end) => end === undefined)).toBe(true);
  });
});
