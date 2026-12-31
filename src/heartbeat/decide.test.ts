import { describe, expect, test } from 'bun:test';
import { EMPTY_BOOK, jobOf, type JobBook } from '@/responsibilities/ledger';
import { EMPTY_STATE, type ResponsibilityState, type Run } from '@/responsibilities/rules';
import { validate, type Agreement, type Fields } from '@/responsibilities/schema';
import { PENDING_EVENTS_KEPT } from '@/responsibilities/rules';
import { BRAIN, cardEnded, decide, LOST, releaseClaim, type DecideInput, type Effect, type Seen } from './decide';
import type { InboxEntry } from './inbox';
import { HEALTH, healthOf } from '../../mods/heartbeat/contract';
import { buildView } from './view';

const NOW = new Date('2026-12-10T05:00:00Z');
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const TOKEN = 'tok';
const RUNNER = { live: true, token: TOKEN, beatAt: at(0) };
const SEEN: Seen = { token: TOKEN, agents: [] };

const agreementOf = (name: string, fields: Fields = {}): Agreement => {
  const loaded = validate(
    name,
    {
      title: name,
      owns: `${name} owned`,
      status: 'active',
      schedule: 'every 2h',
      review: '2027-01-10',
      'done-when': 'done',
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

const TASKS = agreementOf('tasks', { handler: 'tasks', schedule: 'heartbeat', tools: ['proposal_add'] });
const SCOUT = agreementOf('scout', { handler: 'scout', schedule: 'heartbeat' });
const CARD = agreementOf('weekly-goals', {
  handler: 'card',
  schedule: '0 8 * * *',
  card: 'Set the goals',
  prompt: 'Run goals.'
});
const JOB = agreementOf('my-prs');
const OTHER = agreementOf('reviews');

const runOf = (job: string, fields: Partial<Run> = {}): Run => ({
  id: `${job}-run`,
  job,
  kind: job === BRAIN ? 'brain' : 'agent',
  trigger: 'schedule',
  startedAt: at(-10),
  deadlineAt: at(30),
  runner: TOKEN,
  agentId: `agent-${job}`,
  agent: { type: `acme:${job}` },
  policy: { tools: [], shell: 'none', commands: [], writes: [], answersDialogs: false },
  ...fields
});

const bookWith = (jobs: Record<string, Partial<ResponsibilityState>>, fields: Partial<JobBook> = {}): JobBook => ({
  ...EMPTY_BOOK,
  jobs: Object.fromEntries(Object.entries(jobs).map(([name, state]) => [name, { ...EMPTY_STATE, ...state }])),
  ...fields
});

const eventOf = (id: string, kind: string, job?: string): InboxEntry => ({
  event: { v: 1, id, kind, source: 'test', at: at(-1), ...(job ? { job } : {}) },
  file: `/inbox/${id}.json`
});

// A home in use a minute ago, ticked a minute ago, its interval jobs just run, with a live runner ticking. Every job the
// book or the agreements name has a file, unless a test says which do.
const input = (fields: Partial<DecideInput> = {}): DecideInput => ({
  book: bookWith({}, { wokeAt: at(-1) }),
  agreements: [],
  defined: [...(fields.agreements ?? []).map((agreement) => agreement.name), ...Object.keys(fields.book?.jobs ?? {})],
  events: [],
  runner: RUNNER,
  seen: SEEN,
  lastUseAt: at(-1),
  refresh: { refreshedAt: at(-120), why: '' },
  syncRunning: false,
  notes: { on: true, room: 3 },
  tasksFingerprint: 'fp-new',
  lastTickAt: at(-1),
  everyMinutes: 55,
  now: NOW,
  timeZone: 'UTC',
  ...fields
});

const started = (fields: Partial<DecideInput>): string[] => decide(input(fields)).starts.map((start) => start.job);
const effectsOf = (fields: Partial<DecideInput>, kind: Effect['kind']): Effect[] =>
  decide(input(fields)).effects.filter((item) => item.kind === kind);
const interval = { book: bookWith({}) };

describe('the interval jobs', () => {
  test('come due each interval while the home is in use, and not while it is idle', () => {
    expect(started({ ...interval, agreements: [TASKS] })).toEqual(['tasks']);
    expect(decide(input({ ...interval, agreements: [TASKS] })).book.wokeAt).toBe(at(0));
    expect(started({ ...interval, agreements: [TASKS], lastUseAt: at(-120) })).toEqual([]);
    expect(started({ ...interval, agreements: [TASKS], lastUseAt: null })).toEqual([]);
    expect(started({ agreements: [TASKS] }), 'within the interval').toEqual([]);
  });

  test('the brain refreshes when its reasons hold, and tasks waits for it', () => {
    const refresh = { refreshedAt: at(-500), why: '2 inbox captures' };
    expect(started({ ...interval, agreements: [TASKS], refresh })).toEqual([BRAIN]);
    expect(jobOf(decide(input({ ...interval, refresh })).book, BRAIN)).toMatchObject({
      triedAt: at(0),
      retried: false
    });
  });

  test('a refresh that never finished is tried once more, then waits out the window', () => {
    const refresh = { refreshedAt: at(-500), why: 'new feedback' };
    const tried = (minutesAgo: number, retried: boolean) =>
      bookWith({ [BRAIN]: { triedAt: at(-minutesAgo), retried } }, {});
    expect(jobOf(decide(input({ book: tried(60, false), refresh, agreements: [TASKS] })).book, BRAIN).retried).toBe(
      true
    );
    expect(
      started({ book: tried(60, true), refresh, agreements: [TASKS] }),
      'the retry failed too: tasks instead'
    ).toEqual(['tasks']);
    expect(started({ book: tried(7 * 60, true), refresh, agreements: [TASKS] }), 'past the window').toEqual([BRAIN]);
  });

  test('the brain never refreshes during a sync', () => {
    expect(
      started({
        ...interval,
        agreements: [TASKS],
        syncRunning: true,
        refresh: { refreshedAt: '', why: 'never refreshed' }
      })
    ).toEqual(['tasks']);
  });

  test('wake makes the interval jobs due now, and runs tasks past its gate', () => {
    const book = bookWith({ tasks: { fingerprint: 'fp-new' } }, { wokeAt: at(-1) });
    expect(started({ book, agreements: [TASKS], events: [eventOf('w1', 'wake')] })).toEqual(['tasks']);
    expect(
      started({ book, agreements: [TASKS], events: [eventOf('w1', 'wake')], lastUseAt: null }),
      'idle or not'
    ).toEqual(['tasks']);
  });
});

test('the inbox is swept once an interval while the home is in use, never on every tick', () => {
  expect(effectsOf({ ...interval }, 'sweep-cards')).toHaveLength(1);
  expect(effectsOf({}, 'sweep-cards'), 'within the interval').toHaveLength(0);
  expect(effectsOf({ ...interval, lastUseAt: null }, 'sweep-cards'), 'nobody there to see it go').toHaveLength(0);
});

describe('the chain', () => {
  const refresh = { refreshedAt: at(-500), why: 'never refreshed' };

  test("the scout starts on the brain's start while notes are on and have room", () => {
    expect(started({ ...interval, agreements: [TASKS, SCOUT], refresh })).toEqual([BRAIN, 'scout']);
    expect(started({ ...interval, agreements: [TASKS, SCOUT], refresh, notes: { on: false, room: 3 } })).toEqual([
      BRAIN
    ]);
    expect(started({ ...interval, agreements: [TASKS, SCOUT], refresh, notes: { on: true, room: 0 } })).toEqual([
      BRAIN
    ]);
  });

  test("tasks follows the brain's end, past its gate, and the brain's cards are asked for", () => {
    const book = bookWith({ [BRAIN]: { run: runOf(BRAIN) }, tasks: { fingerprint: 'fp-new' } }, { wokeAt: at(-1) });
    const seen = {
      ...SEEN,
      agents: [`agent-${BRAIN}`],
      ended: [{ agentId: `agent-${BRAIN}`, reason: 'answer', answer: 'Brain refreshed.' }]
    };
    const decision = decide(input({ book, seen, agreements: [TASKS] }));
    expect(decision.starts.map((start) => [start.job, start.trigger])).toEqual([['tasks', `job:${BRAIN}:ended`]]);
    expect(jobOf(decision.book, BRAIN).history[0]).toMatchObject({
      runId: `${BRAIN}-run`,
      outcome: 'changed',
      line: 'Brain refreshed.'
    });
    expect(decision.effects.some((item) => item.kind === 'brain-cards')).toBe(true);
  });

  test("tasks with nothing changed is skipped in the CLI, spending no run; cron's tick leaves the gate to the runner's", () => {
    const book = bookWith({ tasks: { fingerprint: 'fp-same' } });
    const cron = decide(input({ book, agreements: [TASKS], tasksFingerprint: null, runner: null, seen: undefined }));
    expect([cron.starts, jobOf(cron.book, 'tasks').pending]).toEqual([[], { trigger: 'interval', at: at(0) }]);
    const skipped = decide(input({ book: cron.book, agreements: [TASKS], tasksFingerprint: 'fp-same' }));
    expect(skipped.starts).toEqual([]);
    expect(jobOf(skipped.book, 'tasks')).toMatchObject({
      lastLine: expect.stringContaining('skipped: nothing changed')
    });
    expect(jobOf(skipped.book, 'tasks').pending).toBeUndefined();
    expect(started({ book: cron.book, agreements: [TASKS], tasksFingerprint: 'fp-new' }), 'changed: it runs').toEqual([
      'tasks'
    ]);
  });
});

describe('agreement jobs', () => {
  test('one at a time, and none while the brain runs', () => {
    expect(started({ agreements: [JOB, OTHER] })).toEqual(['my-prs']);
    expect(jobOf(decide(input({ agreements: [JOB, OTHER] })).book, 'reviews').pending).toEqual({
      trigger: 'schedule',
      at: at(0)
    });
    const reviewsRunning = {
      book: bookWith({ reviews: { run: runOf('reviews') } }, { wokeAt: at(-1) }),
      seen: { ...SEEN, agents: ['agent-reviews'] }
    };
    expect(started({ agreements: [JOB, OTHER], ...reviewsRunning }), 'reviews is running').toEqual([]);
    const brainRunning = {
      book: bookWith({ [BRAIN]: { run: runOf(BRAIN) } }, { wokeAt: at(-1) }),
      seen: { ...SEEN, agents: [`agent-${BRAIN}`] }
    };
    expect(started({ agreements: [JOB], ...brainRunning }), 'the brain is running').toEqual([]);
  });

  test('a Run now that had to wait keeps its place ahead of jobs that waited longer', () => {
    const jobs = ['alpha', 'bravo', 'charlie'].map((name) => agreementOf(name));
    const book = bookWith(
      {
        alpha: { run: runOf('alpha') },
        bravo: { lastRunAt: at(-60), pending: { trigger: 'schedule', at: at(-30) } },
        charlie: { lastRunAt: at(-10) }
      },
      { wokeAt: at(-1) }
    );
    const held = decide(
      input({ agreements: jobs, book, seen: { ...SEEN, agents: ['agent-alpha'] }, events: [eventOf('run-1', 'run', 'charlie')] })
    );
    expect(held.starts).toEqual([]);
    expect(jobOf(held.book, 'charlie').pending?.trigger).toBe('run');
    const ended = { ...SEEN, ended: [{ agentId: 'agent-alpha', reason: 'answer', answer: 'quiet: nothing' }] };
    expect(started({ agreements: jobs, book: held.book, seen: ended })).toEqual(['charlie']);
  });

  test('a live run whose file was deleted still holds the queue until its agent ends', () => {
    const gone = runOf('deleted');
    const decision = decide(
      input({ agreements: [OTHER], book: bookWith({ deleted: { run: gone } }, { wokeAt: at(-1) }), seen: { ...SEEN, agents: ['agent-deleted'] } })
    );
    expect(jobOf(decision.book, 'deleted').run).toEqual(gone);
    expect(decision.starts).toEqual([]);
  });

  test("the home's daily cap and the job's own stop it for the day", () => {
    const homeFull = bookWith({}, { wokeAt: at(-1), day: { day: '2026-12-10', runs: 40, notifications: 0 } });
    expect(started({ agreements: [JOB], book: homeFull })).toEqual([]);
    expect(jobOf(decide(input({ agreements: [JOB], book: homeFull })).book, 'my-prs').lastLine).toBe(
      "skipped: the home's runs for today are used up"
    );
    const ownFull = bookWith({ 'my-prs': { day: '2026-12-10', runsToday: 4 } }, { wokeAt: at(-1) });
    expect(jobOf(decide(input({ agreements: [JOB], book: ownFull })).book, 'my-prs').lastLine).toBe(
      "skipped: today's runs are used up"
    );
  });

  test("Run now is the operator asking: the job's own daily runs don't hold it, the home's still do", () => {
    const ownFull = bookWith({ 'my-prs': { day: '2026-12-10', runsToday: 4, lastRunAt: at(-10) } }, { wokeAt: at(-1) });
    expect(started({ agreements: [JOB], book: ownFull, events: [eventOf('run-1', 'run', 'my-prs')] })).toEqual(['my-prs']);
    const homeFull = { ...ownFull, day: { day: '2026-12-10', runs: 40, notifications: 0 } };
    expect(started({ agreements: [JOB], book: homeFull, events: [eventOf('run-2', 'run', 'my-prs')] })).toEqual([]);
  });

  test('Run now runs a check at once, before its schedule and past its daily runs, with no runner', () => {
    const check = agreementOf('ci', { handler: 'check', schedule: 'every 3h', 'runs-per-day': 2 });
    const ranTwice = bookWith({ ci: { day: '2026-12-10', runsToday: 2, lastRunAt: at(-10) } }, { wokeAt: at(-1) });
    const ask = { agreements: [check], book: ranTwice, runner: null, seen: undefined };
    expect(effectsOf(ask, 'card'), 'not due, and its runs are used up').toHaveLength(0);
    expect(effectsOf({ ...ask, events: [eventOf('run-1', 'run', 'ci')] }, 'card')).toMatchObject([{ job: 'ci' }]);
  });

  test('a start counts toward the home, and the run is answered for this runner', () => {
    const decision = decide(input({ agreements: [JOB] }));
    expect(decision.book.day).toEqual({ day: '2026-12-10', runs: 1, notifications: 0 });
    expect(decision.starts[0]).toMatchObject({ job: 'my-prs', trigger: 'schedule', runner: TOKEN, deadlineAt: at(15) });
    expect(decision.answer.runner).toBe(true);
  });

  test("a pilot's first run reaches the operator, whatever it found", () => {
    const pilot = agreementOf('my-prs', { status: 'pilot' });
    const book = bookWith({ 'my-prs': { run: runOf('my-prs') } }, { wokeAt: at(-1) });
    const seen = {
      ...SEEN,
      agents: ['agent-my-prs'],
      ended: [{ agentId: 'agent-my-prs', reason: 'answer', answer: 'quiet: nothing owed' }]
    };
    expect(effectsOf({ agreements: [pilot], book, seen }, 'alert')).toHaveLength(1);
    expect(effectsOf({ agreements: [JOB], book, seen }, 'alert'), 'an active job stays quiet').toHaveLength(0);
  });

  test('a run that speaks leaves a card in the inbox, holding what it said; a quiet one leaves none', () => {
    const book = bookWith({ 'my-prs': { run: runOf('my-prs') } }, { wokeAt: at(-1) });
    const ended = (answer: string) => ({
      ...SEEN,
      agents: ['agent-my-prs'],
      ended: [{ agentId: 'agent-my-prs', reason: 'answer', answer }]
    });
    expect(effectsOf({ agreements: [JOB], book, seen: ended('changed: 2 threads answered') }, 'result')).toEqual([
      { kind: 'result', job: 'my-prs', runId: 'my-prs-run', title: JOB.title, line: '2 threads answered', answer: 'changed: 2 threads answered' }
    ]);
    expect(effectsOf({ agreements: [JOB], book, seen: ended('quiet: nothing owed') }, 'result')).toEqual([]);
  });

  test('a review a week overdue pauses the job and says why', () => {
    const late = agreementOf('my-prs', { review: '2026-12-01' });
    const decision = decide(input({ agreements: [late] }));
    expect(decision.effects).toContainEqual({ kind: 'status', job: 'my-prs', status: 'paused' });
    expect(jobOf(decision.book, 'my-prs')).toMatchObject({
      state: 'needs-you',
      seenStatus: 'paused',
      needs: expect.stringContaining('paused:')
    });
    expect(decision.starts).toEqual([]);
  });

  test('past until a job retires', () => {
    const ended = agreementOf('my-prs', { until: '2026-12-09', review: '' });
    expect(effectsOf({ agreements: [ended] }, 'status')).toEqual([
      { kind: 'status', job: 'my-prs', status: 'retired' }
    ]);
  });

  test('a status the operator changed is noticed once: back to pilot, and back from a pause', () => {
    const piloted = decide(
      input({
        agreements: [agreementOf('my-prs', { status: 'pilot' })],
        book: bookWith({ 'my-prs': { seenStatus: 'active' } })
      })
    );
    expect(jobOf(piloted.book, 'my-prs')).toMatchObject({ pilotSince: at(0), seenStatus: 'pilot' });
    const paused = bookWith(
      { 'my-prs': { seenStatus: 'paused', state: 'needs-you', needs: 'paused: review', lastLine: 'paused: review' } },
      { wokeAt: at(-1) }
    );
    const resumed = jobOf(
      decide(input({ agreements: [JOB], book: paused, runner: null, seen: undefined })).book,
      'my-prs'
    );
    expect(resumed).toMatchObject({ state: 'idle', seenStatus: 'active' });
    expect([resumed.needs, resumed.lastLine]).toEqual([undefined, undefined]);
    const again = decide(input({ agreements: [agreementOf('my-prs', { status: 'pilot' })], book: piloted.book }));
    expect(jobOf(again.book, 'my-prs').pilotSince, 'noticed once').toBe(at(0));
  });
});

describe('card jobs', () => {
  test('post their card with no runner, once a day', () => {
    const yesterday = bookWith({ 'weekly-goals': { lastRunAt: at(-24 * 60) } }, { wokeAt: at(-1) });
    expect(effectsOf({ agreements: [CARD], book: yesterday, runner: null, seen: undefined }, 'card')).toHaveLength(1);
    const posted = cardEnded(
      input({ agreements: [CARD] }),
      yesterday,
      'weekly-goals',
      'weekly-goals-1',
      'changed: Proposed "Set the goals"'
    );
    expect(jobOf(posted.book, 'weekly-goals')).toMatchObject({
      lastRunAt: at(0),
      lastLine: 'Proposed "Set the goals"'
    });
    expect(effectsOf({ agreements: [CARD], book: posted.book }, 'card'), 'not again today').toHaveLength(0);
  });

  test('two ticks one after another claim one card between them, and its post is recorded once', () => {
    const yesterday = bookWith({ 'weekly-goals': { lastRunAt: at(-24 * 60) } }, { wokeAt: at(-1) });
    const firstInput = input({ agreements: [CARD], book: yesterday, runner: null, seen: undefined });
    const first = decide(firstInput);
    const claim = first.effects.find((item) => item.kind === 'card');
    expect(jobOf(first.book, 'weekly-goals').run).toMatchObject({ id: claim?.kind === 'card' ? claim.runId : '', kind: 'card', runner: '' });
    const second = decide({ ...firstInput, book: first.book, now: new Date(NOW.getTime() + 1) });
    expect(second.effects.filter((item) => item.kind === 'card'), 'the second sees the claim').toEqual([]);
    const posted = cardEnded(firstInput, second.book, 'weekly-goals', claim?.kind === 'card' ? claim.runId : '', 'changed: Posted');
    expect(jobOf(posted.book, 'weekly-goals').history.map((record) => record.outcome)).toEqual(['changed']);
    expect(jobOf(posted.book, 'weekly-goals').run).toBeUndefined();
  });

  test('a card held by its claim never shows as running', () => {
    const yesterday = bookWith({ 'weekly-goals': { lastRunAt: at(-24 * 60) } }, { wokeAt: at(-1) });
    const claimed = decide(input({ agreements: [CARD], book: yesterday, runner: null, seen: undefined }));
    expect(jobOf(claimed.book, 'weekly-goals').run?.kind).toBe('card');
    const view = buildView({
      tickedAt: at(0),
      book: claimed.book,
      cards: [],
      runner: null,
      needsRunner: () => true,
      day: '2026-12-10',
      refreshedAt: '',
      notes: { sent: 0, cap: 3 },
      inbox: { waiting: 0, rejected: 0 },
      reportsRoot: '/reports'
    });
    expect(view.running).toEqual([]);
  });

  test('a claim whose tick was cut off goes by the clock and is claimed afresh, with no failure recorded; one whose post failed is let go for the next tick', () => {
    const yesterday = bookWith({ 'weekly-goals': { lastRunAt: at(-24 * 60) } }, { wokeAt: at(-1) });
    const claimed = decide(input({ agreements: [CARD], book: yesterday }));
    const runId = jobOf(claimed.book, 'weekly-goals').run?.id ?? '';
    const later = (minutes: number): DecideInput =>
      input({ agreements: [CARD], book: claimed.book, now: new Date(NOW.getTime() + minutes * 60_000), lastTickAt: at(minutes - 1) });
    expect(jobOf(decide(later(4)).book, 'weekly-goals').run?.id, 'still posting').toBe(runId);
    const cutOff = decide(later(6));
    const again = jobOf(cutOff.book, 'weekly-goals');
    expect(again.run?.startedAt).toBe(at(6));
    expect([again.history, again.lastOutcome]).toEqual([[], undefined]);
    expect(cutOff.effects.filter((item) => item.kind === 'card')).toHaveLength(1);
    expect(cutOff.effects.filter((item) => item.kind === 'alert')).toEqual([]);
    const released = releaseClaim(claimed.book, 'weekly-goals', runId);
    expect(jobOf(released, 'weekly-goals').run).toBeUndefined();
    expect(decide(input({ agreements: [CARD], book: released })).effects.filter((item) => item.kind === 'card')).toHaveLength(1);
  });

  test('a Run now cut off before its card went out is tried again, though its schedule isn’t due and its event is gone', () => {
    const justRan = bookWith({ 'weekly-goals': { lastRunAt: at(-60) } }, { wokeAt: at(-1) });
    const event = { ...eventOf('e-1', 'run'), event: { ...eventOf('e-1', 'run').event, job: 'weekly-goals' } };
    const claimed = decide(input({ agreements: [CARD], book: justRan, events: [event] }));
    expect(jobOf(claimed.book, 'weekly-goals').run?.trigger).toBe('run');
    const next = { book: claimed.book, now: new Date(at(6)), lastTickAt: at(5) };
    const again = decide(input({ agreements: [CARD], ...next }));
    expect(again.effects.filter((item) => item.kind === 'card')).toHaveLength(1);
    const paused = decide(input({ agreements: [{ ...CARD, status: 'paused' }], ...next }));
    expect(jobOf(paused.book, 'weekly-goals').pending, 'paused since, so nothing waits for the day it is resumed').toBeUndefined();
  });
});

describe('the runner and lost runs', () => {
  test("a tick from a runner that isn't the live one changes none of its runs and starts nothing", () => {
    const book = bookWith({ 'my-prs': { run: runOf('my-prs') } }, { wokeAt: at(-1) });
    const seen = {
      token: 'other',
      agents: [],
      ended: [{ agentId: 'agent-my-prs', reason: 'answer', answer: 'changed: done' }]
    };
    const decision = decide(input({ agreements: [JOB, OTHER], book, seen }));
    expect(jobOf(decision.book, 'my-prs').run?.id).toBe('my-prs-run');
    expect(decision.starts).toEqual([]);
    expect(decision.answer.runner).toBe(false);
  });

  test('a run ends as lost: its runner gone or replaced, its agent gone, never attached, or past its deadline', () => {
    const lostWith = (run: Run, fields: Partial<DecideInput> = {}): string | undefined =>
      jobOf(
        decide(input({ agreements: [JOB], book: bookWith({ 'my-prs': { run } }, { wokeAt: at(-1) }), ...fields })).book,
        'my-prs'
      ).history[0]?.line;
    const agentThere = { seen: { ...SEEN, agents: ['agent-my-prs'] } };
    expect(lostWith(runOf('my-prs'), { runner: { ...RUNNER, live: false }, seen: undefined })).toBe(
      LOST.runner.replace('error: ', '')
    );
    expect(lostWith(runOf('my-prs', { runner: 'replaced' }), agentThere)).toBe(LOST.runner.replace('error: ', ''));
    expect(lostWith(runOf('my-prs'), { seen: SEEN })).toBe(LOST.agent.replace('error: ', ''));
    expect(lostWith(runOf('my-prs', { agentId: undefined, startedAt: at(-6) }), agentThere)).toBe(
      LOST.unattached.replace('error: ', '')
    );
    expect(lostWith(runOf('my-prs', { deadlineAt: at(-1) }), agentThere)).toBe(LOST.timedOut.replace('error: ', ''));
    expect(lostWith(runOf('my-prs'), agentThere), 'a healthy run keeps going').toBeUndefined();
  });

  test("a run its runner's going away cut off is interrupted, not failed: no card, alert or report; a timed-out one still fails", () => {
    const ended = (run: Run, fields: Partial<DecideInput>) =>
      decide(input({ agreements: [JOB], book: bookWith({ 'my-prs': { run } }, { wokeAt: at(-1) }), ...fields }));
    const cut = ended(runOf('my-prs'), { runner: { ...RUNNER, live: false }, seen: undefined });
    expect(jobOf(cut.book, 'my-prs')).toMatchObject({
      state: 'idle',
      lastOutcome: 'interrupted',
      lastLine: 'interrupted: the runner stopped mid-run; trying once more'
    });
    expect(cut.effects.filter((item) => ['result', 'alert', 'report'].includes(item.kind))).toEqual([]);
    const late = ended(runOf('my-prs', { deadlineAt: at(-1), trigger: 'retry' }), { seen: { ...SEEN, agents: ['agent-my-prs'] } });
    expect(jobOf(late.book, 'my-prs')).toMatchObject({ state: 'error', lastOutcome: 'error' });
    expect(late.effects.some((item) => item.kind === 'result')).toBe(true);
  });

  test('a run no agent took yet, of a job an update made code, is interrupted unstarted; one its agent already runs goes on', () => {
    const madeCode = { ...JOB, handler: 'check' as const };
    const ended = (run: Run) =>
      decide(input({ agreements: [madeCode], book: bookWith({ 'my-prs': { run } }, { wokeAt: at(-1) }), seen: { ...SEEN, agents: ['agent-my-prs'] } }));
    const unstarted = jobOf(ended(runOf('my-prs', { agentId: undefined })).book, 'my-prs');
    expect(unstarted).toMatchObject({ lastOutcome: 'interrupted', lastLine: 'interrupted: its job changed before the run started' });
    expect(unstarted.run?.kind, 'the stored brief is gone').not.toBe('agent');
    expect(jobOf(ended(runOf('my-prs')).book, 'my-prs').run?.id).toBe('my-prs-run');
  });

  test("an agent's answer that reads like an interruption is still its own failure, and an interruption counts no run", () => {
    const book = bookWith({ 'my-prs': { run: runOf('my-prs') } }, { wokeAt: at(-1) });
    const posing = decide(input({ agreements: [JOB], book, seen: { ...SEEN, ended: [{ agentId: 'agent-my-prs', reason: 'answer', answer: LOST.runner }] } }));
    expect(jobOf(posing.book, 'my-prs').lastOutcome).toBe('error');
    const cut = decide(input({ agreements: [JOB], book, runner: { ...RUNNER, live: false }, seen: undefined }));
    expect(jobOf(cut.book, 'my-prs').runsToday).toBe(jobOf(book, 'my-prs').runsToday);
  });

  test('an attached run loses its prompt and keeps its agent', () => {
    const book = bookWith(
      { 'my-prs': { run: runOf('my-prs', { agentId: undefined, prompt: 'Do it.' }) } },
      { wokeAt: at(-1) }
    );
    const seen = { ...SEEN, agents: ['a-9'], attached: [{ runId: 'my-prs-run', agentId: 'a-9' }] };
    const run = jobOf(decide(input({ agreements: [JOB], book, seen })).book, 'my-prs').run;
    expect([run?.agentId, run?.prompt]).toEqual(['a-9', undefined]);
  });

  test('an end applied twice is recorded once', () => {
    const book = bookWith({ 'my-prs': { run: runOf('my-prs') } }, { wokeAt: at(-1) });
    const end = { agentId: 'agent-my-prs', reason: 'answer', answer: 'changed: 2 threads answered' };
    const once = decide(
      input({ agreements: [JOB], book, seen: { ...SEEN, agents: ['agent-my-prs'], ended: [end, end] } })
    );
    expect(jobOf(once.book, 'my-prs').history).toHaveLength(1);
    const twice = decide(input({ agreements: [JOB], book: once.book, seen: { ...SEEN, ended: [end] } }));
    expect(jobOf(twice.book, 'my-prs').history).toHaveLength(1);
    expect(
      effectsOf({ agreements: [JOB], book, seen: { ...SEEN, agents: ['agent-my-prs'], ended: [end, end] } }, 'report')
    ).toHaveLength(1);
  });
});

describe('a run that died', () => {
  const daily = agreementOf('evening-wrap', { schedule: '0 5 * * *', 'runs-per-day': 1 });
  const dying = (fields: Partial<Run> = {}): JobBook =>
    bookWith({ 'evening-wrap': { run: runOf('evening-wrap', { deadlineAt: at(-1), ...fields }) } }, { wokeAt: at(-1) });
  const seen = { ...SEEN, agents: ['agent-evening-wrap'] };

  test('is tried once more in the same slot, with no card, alert or report, and costs none of the day\'s runs', () => {
    const first = decide(input({ agreements: [daily], book: dying(), seen }));
    expect(first.starts.map((start) => [start.job, start.trigger])).toEqual([['evening-wrap', 'retry']]);
    expect(first.effects.filter((item) => ['result', 'alert', 'report'].includes(item.kind))).toEqual([]);
    expect(jobOf(first.book, 'evening-wrap')).toMatchObject({
      runsToday: 0,
      lastLine: 'interrupted: timed out; trying once more'
    });
  });

  test('is never tried a third time: a retry that dies is an error the operator hears about', () => {
    const second = decide(input({ agreements: [daily], book: dying({ trigger: 'retry', lastTry: true }), seen }));
    expect(second.starts).toEqual([]);
    expect(jobOf(second.book, 'evening-wrap')).toMatchObject({ lastOutcome: 'error', lastLine: 'timed out' });
    expect(jobOf(second.book, 'evening-wrap').pending).toBeUndefined();
    expect(second.effects.some((item) => item.kind === 'result')).toBe(true);
  });

  test('an event that waited before the loss rides on the retry, whose own loss is still reported', () => {
    const event = { v: 1 as const, id: 'r1', kind: 'review.request', source: 'test', at: at(-2), job: 'evening-wrap', data: { title: 'review-421' } };
    const waiting = decide(input({ agreements: [daily], book: dying({ deadlineAt: at(30) }), seen, events: [{ event, file: '/inbox/r1.json' }] }));
    expect(jobOf(waiting.book, 'evening-wrap').pending?.trigger).toBe('review.request');
    const next = decide(input({ agreements: [daily], book: waiting.book, seen: SEEN, now: new Date(at(1)), lastTickAt: at(0) }));
    expect(next.starts.map((start) => [start.lastTry, start.events?.[0]?.data?.title])).toEqual([[true, 'review-421']]);
  });

  test('a last try that a Run now or another job\'s end also asked for is still the last, and still a follow-up', () => {
    const asked = decide(input({ agreements: [daily], book: dying({ deadlineAt: at(30) }), seen, events: [eventOf('run-1', 'run', 'evening-wrap')] }));
    const next = decide(input({ agreements: [daily], book: asked.book, seen: SEEN, now: new Date(at(1)), lastTickAt: at(0) }));
    expect(next.starts.map(({ trigger, lastTry }) => [trigger, lastTry])).toEqual([['run', true]]);
    const lost = decide(input({ agreements: [daily], book: dying({ trigger: 'run', lastTry: true, runner: 'gone', deadlineAt: at(30) }), seen }));
    expect(jobOf(lost.book, 'evening-wrap').lastOutcome).toBe('error');
    const owed = bookWith({ 'evening-wrap': { ...jobOf(dying(), 'evening-wrap'), pending: { trigger: 'job:tasks:changed', followUp: true, at: at(-2) } } }, { wokeAt: at(-1) });
    const both = decide(input({ agreements: [daily], book: owed, seen }));
    expect(both.starts.map(({ lastTry, followUp }) => [lastTry, followUp])).toEqual([[true, true]]);
  });

  test('a retry whose runner went away is reported too; one ended by turning the heartbeat off is not', () => {
    const orphan = dying({ trigger: 'retry', lastTry: true, runner: 'gone', deadlineAt: at(30) });
    const lost = decide(input({ agreements: [daily], book: orphan, seen }));
    expect(jobOf(lost.book, 'evening-wrap')).toMatchObject({ lastOutcome: 'error', lastLine: 'the runner stopped mid-run' });
    expect(jobOf(lost.book, 'evening-wrap').pending).toBeUndefined();
    expect(lost.effects.some((item) => item.kind === 'result')).toBe(true);
    const off = decide(input({ agreements: [daily], book: dying({ trigger: 'retry', lastTry: true, deadlineAt: at(30) }), seen: { ...seen, off: true } }));
    expect(jobOf(off.book, 'evening-wrap').lastOutcome).toBe('interrupted');
  });

  const answered = { ...SEEN, ended: [{ agentId: 'agent-evening-wrap', reason: 'answer', answer: 'error: no token' }] };
  const stopped = { ...SEEN, ended: [{ agentId: 'agent-evening-wrap', reason: 'aborted', answer: '' }] };
  const alive = { deadlineAt: at(30) };

  test.each<[string, Partial<Run>, Seen]>([
    ['it answered with an error of its own', alive, answered],
    ['the engine stopped it', alive, stopped],
    ['the heartbeat was turned off', alive, { ...seen, off: true }],
    ['the engine stopped it in the last tick before off', alive, { ...stopped, off: true }],
    ['an event raised it', { trigger: 'review.request' }, seen]
  ])("isn't tried again when %s", (_why, run, saw) => {
    const decision = decide(input({ agreements: [daily], book: dying(run), seen: saw }));
    expect([decision.starts, jobOf(decision.book, 'evening-wrap').pending]).toEqual([[], undefined]);
  });

  test('waits in its slot for the runner to come back', () => {
    const gone = decide(input({ agreements: [daily], book: dying({ deadlineAt: at(30) }), runner: null, seen: undefined }));
    expect(jobOf(gone.book, 'evening-wrap').pending).toEqual({ trigger: 'retry', lastTry: true, at: at(0) });
    expect(decide(input({ agreements: [daily], book: gone.book })).starts.map((start) => start.trigger)).toEqual(['retry']);
  });
});

describe("a job that starts on another's end", () => {
  const prep = agreementOf('prep', { schedule: '', on: ['job:morning-brief:changed'], 'runs-per-day': 2 });
  const brief = agreementOf('morning-brief', { schedule: '0 7 * * *' });
  const ending = (answer: string, fields: Partial<DecideInput> = {}, agreements: Agreement[] = [brief, prep]) =>
    decide(
      input({
        agreements,
        book: bookWith({ 'morning-brief': { run: runOf('morning-brief') } }, { wokeAt: at(-1) }),
        seen: { ...SEEN, ended: [{ agentId: 'agent-morning-brief', reason: 'answer', answer }] },
        ...fields
      })
    );

  test('starts in the same tick when that job changed something, and not when it was quiet or failed', () => {
    expect(ending('changed: brief written').starts.map((start) => [start.job, start.trigger])).toEqual([['prep', 'job:morning-brief:changed']]);
    expect(ending('quiet: already written').starts).toEqual([]);
    expect(ending('error: no home').starts).toEqual([]);
  });

  test("follows a home's own copy of that job as it follows the shipped one, once even when it names both", () => {
    const own = agreementOf('acme-brief', { schedule: '0 7 * * *', replaces: 'morning-brief' });
    const after = (listener: Agreement) =>
      decide(
        input({
          agreements: [own, listener],
          book: bookWith({ 'acme-brief': { run: runOf('acme-brief') } }, { wokeAt: at(-1) }),
          seen: { ...SEEN, ended: [{ agentId: 'agent-acme-brief', reason: 'answer', answer: 'changed: brief written' }] }
        })
      ).starts.map((start) => start.job);
    const both = agreementOf('prep', { schedule: '', on: ['job:morning-brief:changed', 'job:acme-brief:changed'] });
    expect([after(prep), after(both)]).toEqual([['prep'], ['prep']]);
  });

  test('waits in its slot when it cannot start yet, and runs once', () => {
    const held = ending('changed: brief written', { lastTickAt: at(-30) });
    expect([held.starts, jobOf(held.book, 'prep').pending?.trigger]).toEqual([[], 'job:morning-brief:changed']);
    const next = decide(input({ agreements: [brief, prep], book: { ...held.book, settleUntil: at(-1) } }));
    expect(next.starts.map((start) => start.job)).toEqual(['prep']);
    expect(jobOf(next.book, 'prep').pending).toBeUndefined();
  });

  test('jobs that listen to each other, or to themselves, stop after one', () => {
    const [one, two] = [agreementOf('one', { schedule: '', on: ['job:two:changed'] }), agreementOf('two', { schedule: '', on: ['job:one:changed'] })];
    const end = (fields: Partial<Run>) =>
      decide(
        input({
          agreements: [one, two],
          book: bookWith({ one: { run: runOf('one', fields) } }, { wokeAt: at(-1) }),
          seen: { ...SEEN, ended: [{ agentId: 'agent-one', reason: 'answer', answer: 'changed: x' }] }
        })
      ).starts.map((start) => start.job);
    expect([end({}), end({ trigger: 'job:two:changed', followUp: true })]).toEqual([['two'], []]);
  });
});

describe('a job that ends itself', () => {
  const watch = agreementOf('refund', { until: '2026-12-20', review: '' });
  const answering = (answer: string) =>
    decide(
      input({
        agreements: [watch],
        book: bookWith({ refund: { run: runOf('refund'), seenStatus: 'active' } }, { wokeAt: at(-1) }),
        seen: { ...SEEN, ended: [{ agentId: 'agent-refund', reason: 'answer', answer }] }
      })
    );

  test('a watch that ends on done: is set retired, with one card', () => {
    const done = answering('done: the refund landed');
    expect(done.effects).toContainEqual({ kind: 'status', job: 'refund', status: 'retired' });
    expect(done.effects.filter((item) => item.kind === 'result')).toHaveLength(1);
  });

  test('nothing starts it again in the tick that ended it, an event waiting for it included', () => {
    const listening = agreementOf('refund', { until: '2026-12-20', review: '', on: ['mail.*'] });
    const end = decide(
      input({
        agreements: [listening],
        book: bookWith({ refund: { run: runOf('refund'), seenStatus: 'active', lastRunAt: at(-600) } }, { wokeAt: at(-1) }),
        seen: { ...SEEN, ended: [{ agentId: 'agent-refund', reason: 'answer', answer: 'done: it landed' }] },
        events: [eventOf('m-1', 'mail.received')]
      })
    );
    expect(end.starts).toEqual([]);
  });
});

describe('a pilot', () => {
  const pilot = agreementOf('digest', { status: 'pilot', review: '', schedule: '0 19 * * *' });
  const sinceAfter = (state: Partial<ResponsibilityState>, fields: Partial<DecideInput> = {}): string | undefined =>
    jobOf(decide(input({ agreements: [pilot], book: bookWith({ digest: { lastRunAt: at(-60), ...state } }, { wokeAt: at(-1) }), ...fields })).book, 'digest').pilotSince;

  test('keeps when its trial began: at switch-on, afresh when put back on trial, now for one already on it, and through a run', () => {
    expect(sinceAfter({})).toBe(at(0));
    expect(sinceAfter({ seenStatus: 'active', pilotSince: at(-90_000) })).toBe(at(0));
    expect(sinceAfter({ seenStatus: 'pilot' })).toBe(at(0));
    const ended = { ...SEEN, ended: [{ agentId: 'agent-digest', reason: 'answer', answer: 'quiet: nothing' }] };
    expect(sinceAfter({ run: runOf('digest'), seenStatus: 'pilot', pilotSince: at(-500) }, { seen: ended })).toBe(at(-500));
  });
});

describe('settling and waiting', () => {
  test('after a gap nothing starts for two minutes; then it does', () => {
    const woke = decide(input({ agreements: [JOB], lastTickAt: at(-30) }));
    expect([woke.starts, woke.book.settleUntil]).toEqual([[], at(2)]);
    expect(started({ agreements: [JOB], book: { ...woke.book, settleUntil: at(1) } }), 'still settling').toEqual([]);
    const settled = decide(input({ agreements: [JOB], book: { ...woke.book, settleUntil: at(-1) } }));
    expect([settled.starts.map((start) => start.job), settled.book.settleUntil]).toEqual([['my-prs'], undefined]);
    expect(decide(input({ agreements: [JOB], lastTickAt: null })).book.settleUntil, 'a first tick settles too').toBe(
      at(2)
    );
  });

  test("model work waits in its slot with no runner, then starts in the runner's tick", () => {
    const waiting = decide(input({ agreements: [JOB], runner: null, seen: undefined }));
    expect([waiting.starts, jobOf(waiting.book, 'my-prs').pending]).toEqual([[], { trigger: 'schedule', at: at(0) }]);
    const runner = decide(input({ agreements: [JOB], book: waiting.book }));
    expect([runner.starts.map((start) => start.job), jobOf(runner.book, 'my-prs').pending]).toEqual([
      ['my-prs'],
      undefined
    ]);
  });

  test('a missed time too late to run is let go, whether it came due now or was waiting; Run now still runs', () => {
    const brief = (hours: number): Agreement => agreementOf('brief', { schedule: '0 1 * * *', 'catch-up': `${hours}h` });
    const lastRunAt = at(-3 * 24 * 60);
    const missed = bookWith({ brief: { lastRunAt } }, { wokeAt: at(-1) });
    expect(started({ agreements: [brief(5)], book: missed }), '4 hours late').toEqual(['brief']);
    expect(started({ agreements: [brief(3)], book: missed })).toEqual([]);

    const waiting = (pending: ResponsibilityState['pending']): JobBook =>
      bookWith({ brief: { lastRunAt, pending } }, { wokeAt: at(-1) });
    const scheduled = { trigger: 'schedule', at: at(-200) };
    expect(started({ agreements: [brief(5)], book: waiting(scheduled) })).toEqual(['brief']);
    const dropped = decide(input({ agreements: [brief(3)], book: waiting(scheduled) }));
    expect([dropped.starts, jobOf(dropped.book, 'brief').pending]).toEqual([[], undefined]);
    expect(started({ agreements: [brief(3)], book: waiting({ trigger: 'run', force: true, at: at(-200) }) })).toEqual(['brief']);
  });

  test('the pending slot keeps one catch-up, the first, never a backlog', () => {
    const held = bookWith(
      { 'my-prs': { pending: { trigger: 'run', at: at(-30) } }, reviews: { run: runOf('reviews') } },
      { wokeAt: at(-1) }
    );
    const seen = { ...SEEN, agents: ['agent-reviews'] };
    const again = decide(
      input({
        agreements: [JOB, OTHER],
        book: held,
        seen,
        events: [eventOf('r2', 'run', 'my-prs'), eventOf('r3', 'run', 'my-prs')]
      })
    );
    expect(jobOf(again.book, 'my-prs').pending).toEqual({ trigger: 'run', force: true, at: at(-30) });
    expect(again.starts).toEqual([]);
  });
});

describe('events', () => {
  const listening = agreementOf('pr-reviews', { schedule: '', on: ['github.pull_request.*'] });

  test('a job whose on: matches the kind starts; one that does not stays put', () => {
    const decision = decide(
      input({ agreements: [listening], events: [eventOf('gh-1', 'github.pull_request.review_requested')] })
    );
    expect(decision.starts.map((start) => [start.job, start.trigger])).toEqual([
      ['pr-reviews', 'github.pull_request.review_requested']
    ]);
    expect(started({ agreements: [listening], events: [eventOf('gh-2', 'github.push')] })).toEqual([]);
  });

  test('the event rides on its start, and in the pending slot while it waits; a bare Run now carries none', () => {
    const entry = eventOf('gh-3', 'github.pull_request.review_requested');
    const withData: InboxEntry = { ...entry, event: { ...entry.event, data: { repo: 'acme/web', number: 412 } } };
    const quoted = { kind: withData.event.kind, source: 'test', at: at(-1), data: { repo: 'acme/web', number: 412 } };
    expect(decide(input({ agreements: [listening], events: [withData] })).starts[0]?.events).toEqual([quoted]);
    const waiting = decide(input({ agreements: [listening], events: [withData], runner: null, seen: undefined }));
    expect(jobOf(waiting.book, 'pr-reviews').pending?.events).toEqual([quoted]);
    expect(decide(input({ agreements: [listening], book: waiting.book })).starts[0]?.events).toEqual([quoted]);
    const book = bookWith({ 'my-prs': { lastRunAt: at(-10) } }, { wokeAt: at(-1) });
    const [bare] = decide(input({ agreements: [JOB], book, events: [eventOf('run-2', 'run', 'my-prs')] })).starts;
    expect(bare?.trigger).toBe('run');
    expect(bare?.events).toBeUndefined();
  });

  test('with no runner, every event for a job waits in its one slot, and the catch-up run carries them all', () => {
    const withData = (id: string, number: number): InboxEntry => {
      const entry = eventOf(id, 'github.pull_request.opened');
      return { ...entry, event: { ...entry.event, data: { number } } };
    };
    const cron = { runner: null, seen: undefined };
    const first = decide(input({ agreements: [listening], events: [withData('gh-1', 1), withData('gh-2', 2)], ...cron }));
    const second = decide(input({ agreements: [listening], book: first.book, events: [withData('gh-3', 3)], ...cron }));
    const numbers = (events: readonly { data?: Readonly<Record<string, unknown>> }[] | undefined): unknown[] =>
      (events ?? []).map((event) => event.data?.number);
    expect(numbers(jobOf(second.book, 'pr-reviews').pending?.events)).toEqual([1, 2, 3]);
    const caughtUp = decide(input({ agreements: [listening], book: second.book }));
    expect(caughtUp.starts.map((start) => [start.job, numbers(start.events)])).toEqual([['pr-reviews', [1, 2, 3]]]);
    expect(jobOf(caughtUp.book, 'pr-reviews').pending).toBeUndefined();
  });

  test('the slot keeps the newest events up to its bound and counts what it dropped; a bare Run now adds none', () => {
    const many = Array.from({ length: PENDING_EVENTS_KEPT + 3 }, (_, i) => {
      const entry = eventOf(`gh-${i}`, 'github.pull_request.opened');
      return { ...entry, event: { ...entry.event, data: { number: i } } };
    });
    const cron = { runner: null, seen: undefined };
    const held = decide(input({ agreements: [listening], events: many, ...cron }));
    const pending = jobOf(held.book, 'pr-reviews').pending;
    expect([pending?.events?.length, pending?.dropped, pending?.events?.[0]?.data?.number]).toEqual([PENDING_EVENTS_KEPT, 3, 3]);
    const ran = decide(input({ agreements: [listening], book: held.book, events: [eventOf('run-1', 'run', 'pr-reviews')], ...cron }));
    expect(jobOf(ran.book, 'pr-reviews').pending).toMatchObject({ events: pending?.events, dropped: 3, trigger: 'run' });
  });

  test('Run now starts the job before its schedule, and the event is consumed', () => {
    const book = bookWith({ 'my-prs': { lastRunAt: at(-10) } }, { wokeAt: at(-1) });
    const decision = decide(input({ agreements: [JOB], book, events: [eventOf('run-1', 'run', 'my-prs')] }));
    expect(decision.starts.map((start) => [start.job, start.trigger])).toEqual([['my-prs', 'run']]);
    expect(decision.effects).toContainEqual({ kind: 'consume', files: ['/inbox/run-1.json'] });
    expect(decision.book.events).toEqual(['run-1']);
  });

  test('a repeated event id is dropped, consumed and logged', () => {
    const book = bookWith({ 'my-prs': { lastRunAt: at(-10) } }, { wokeAt: at(-1), events: ['run-1'] });
    const decision = decide(input({ agreements: [JOB], book, events: [eventOf('run-1', 'run', 'my-prs')] }));
    expect(decision.starts).toEqual([]);
    expect(decision.effects).toContainEqual({ kind: 'consume', files: ['/inbox/run-1.json'] });
    expect(decision.effects).toContainEqual({ kind: 'log', line: 'dropped a repeat of event run-1' });
  });

  test('an event nobody wants is consumed and logged, never left to pile up', () => {
    const decision = decide(input({ agreements: [JOB], events: [eventOf('x-1', 'calendar.event.created')] }));
    expect(decision.effects).toContainEqual({ kind: 'log', line: 'nobody wants event x-1 (calendar.event.created)' });
    expect(decision.effects).toContainEqual({ kind: 'consume', files: ['/inbox/x-1.json'] });
  });

  test('the next tick is asked for within five minutes, and no later than the soonest thing due', () => {
    const nextAt = Date.parse(decide(input({ agreements: [] })).answer.nextAt);
    expect(nextAt).toBe(NOW.getTime() + 5 * 60_000);
    // Due now: whichever pulse comes next ticks, however few ms after the last one this tick landed.
    const soon = Date.parse(decide(input({ agreements: [JOB], runner: null, seen: undefined })).answer.nextAt);
    expect(soon).toBeLessThanOrEqual(NOW.getTime());
  });
});

describe('the tick ceiling', () => {
  test('a runner-only home ticking every five minutes never reads as waking from a gap', () => {
    const ticks = [1, 2, 3, 4].reduce<{ book: JobBook; at: Date; logs: string[] }>(
      (acc) => {
        const decision = decide(
          input({ book: acc.book, lastUseAt: null, lastTickAt: acc.at.toISOString(), now: new Date(acc.at.getTime() + 5 * 60_000) })
        );
        const lines = decision.effects.flatMap((item) => (item.kind === 'log' ? [item.line] : []));
        return { book: decision.book, at: new Date(Date.parse(decision.answer.nextAt)), logs: [...acc.logs, ...lines] };
      },
      { book: bookWith({}, { wokeAt: at(-1) }), at: NOW, logs: [] }
    );
    expect(ticks.logs.filter((line) => line.startsWith('woke after a gap'))).toEqual([]);
    expect(ticks.book.settleUntil).toBeUndefined();
  });
});

describe('fixes', () => {
  test('a Mac that keeps waking for seconds starts nothing, however close its ticks; once it stays up, the run starts', () => {
    const naps = [0, 3, 6, 12].reduce<{ book: JobBook; starts: number }>(
      (acc, minutes) => {
        const tick = decide(
          input({ agreements: [JOB], book: acc.book, seen: { ...SEEN, slept: true }, now: new Date(at(minutes)), lastTickAt: at(minutes - 3) })
        );
        return { book: tick.book, starts: acc.starts + tick.starts.length };
      },
      { book: bookWith({}, { wokeAt: at(-1) }), starts: 0 }
    );
    expect(naps.starts).toBe(0);
    const up = [13, 14, 15].map((minutes) =>
      started({ agreements: [JOB], book: naps.book, now: new Date(at(minutes)), lastTickAt: at(minutes - 1) })
    );
    expect(up).toEqual([[], ['my-prs'], ['my-prs']]);
    expect(started({ agreements: [JOB], lastTickAt: at(-3) }), 'the control: the same ticks awake').toEqual(['my-prs']);
  });

  test('a wake while settling is held in the slot, then runs once settling ends', () => {
    const book = bookWith({ tasks: { fingerprint: 'fp-new' } }, { wokeAt: at(-1), settleUntil: at(1) });
    const held = decide(input({ book, agreements: [TASKS], events: [eventOf('w1', 'wake')] }));
    expect([held.starts, jobOf(held.book, 'tasks').pending?.trigger]).toEqual([[], 'wake']);
    const settled = decide(input({ book: { ...held.book, settleUntil: at(-1) }, agreements: [TASKS] }));
    expect(settled.starts.map((item) => [item.job, item.trigger])).toEqual([['tasks', 'wake']]);
  });

  test("a paused job's and a deleted job's pending slot is dropped, and neither waits in the view", () => {
    const pending = { trigger: 'schedule', at: at(-5) };
    const book = bookWith({ 'my-prs': { pending }, gone: { pending } }, { wokeAt: at(-1) });
    const decision = decide(input({ agreements: [agreementOf('my-prs', { status: 'paused' })], book }));
    expect([jobOf(decision.book, 'my-prs').pending, jobOf(decision.book, 'gone').pending]).toEqual([undefined, undefined]);
    const view = buildView({
      tickedAt: at(0),
      book: decision.book,
      cards: [],
      runner: null,
      needsRunner: () => true,
      day: '2026-12-10',
      refreshedAt: '',
      notes: { sent: 0, cap: 3 },
      inbox: { waiting: 0, rejected: 0 },
      reportsRoot: '/home/ada/reports'
    });
    expect(view.waiting).toEqual([]);
  });

  test('a due job held by its cap leaves the book alone after the first tick, and asks for no early tick', () => {
    const ownFull = bookWith({ 'my-prs': { day: '2026-12-10', runsToday: 4 } }, { wokeAt: at(-1) });
    const first = decide(input({ agreements: [JOB], book: ownFull }));
    const second = decide(input({ agreements: [JOB], book: first.book }));
    const third = decide(input({ agreements: [JOB], book: second.book }));
    expect([second.book, third.book]).toEqual([first.book, first.book]);
    expect(second.effects.filter((item) => item.kind === 'log')).toEqual([]);
    expect(Date.parse(second.answer.nextAt)).toBe(NOW.getTime() + 5 * 60_000);
  });

  test('the tick after a gap ends no run for its runner, while the clocks still do', () => {
    const lost = { runner: { ...RUNNER, live: false }, seen: undefined, lastTickAt: at(-30) };
    const kept = decide(input({ agreements: [JOB], book: bookWith({ 'my-prs': { run: runOf('my-prs') } }), ...lost }));
    expect([jobOf(kept.book, 'my-prs').run?.id, jobOf(kept.book, 'my-prs').history]).toEqual(['my-prs-run', []]);
    const late = bookWith({ 'my-prs': { run: runOf('my-prs', { deadlineAt: at(-1) }) } });
    expect(jobOf(decide(input({ agreements: [JOB], book: late, ...lost })).book, 'my-prs').history[0]?.line).toBe(
      LOST.timedOut.replace('error: ', '')
    );
    const next = decide(input({ agreements: [JOB], book: kept.book, ...lost, now: new Date(at(3)), lastTickAt: at(2) }));
    expect(jobOf(next.book, 'my-prs').history[0]?.line, 'once settled').toBe(LOST.runner.replace('error: ', ''));
  });

  test("no run is ended as its runner's while settling, though cron's next tick has no gap", () => {
    const lost = { runner: { ...RUNNER, live: false }, seen: undefined };
    const gap = decide(input({ agreements: [JOB], book: bookWith({ 'my-prs': { run: runOf('my-prs') } }), ...lost, lastTickAt: at(-30) }));
    const minuteOn = decide(input({ agreements: [JOB], book: gap.book, ...lost, now: new Date(at(1)), lastTickAt: at(0) }));
    expect(jobOf(minuteOn.book, 'my-prs').run?.id, 'a minute into settling').toBe('my-prs-run');
  });

  test("off ends every run its runner holds, attached or not, once and interrupted, so the heartbeat reads off, not runnerless", () => {
    const book = bookWith({ 'my-prs': { run: runOf('my-prs', { agentId: undefined }) }, reviews: { run: runOf('reviews') } }, { wokeAt: at(-1) });
    const seen: Seen = { ...SEEN, off: true, agents: ['agent-reviews'] };
    const off = decide(input({ agreements: [JOB, OTHER], book, seen }));
    expect(
      ['my-prs', 'reviews'].map((name) => [jobOf(off.book, name).run, jobOf(off.book, name).history.map((record) => [record.outcome, record.line])])
    ).toEqual([
      [undefined, [['interrupted', 'the heartbeat was turned off']]],
      [undefined, [['interrupted', 'the heartbeat was turned off']]]
    ]);
    const view = buildView({ tickedAt: at(0), book: off.book, cards: [], runner: null, needsRunner: () => true, day: '2026-12-10', refreshedAt: '', notes: { sent: 0, cap: 3 }, inbox: { waiting: 0, rejected: 0 }, reportsRoot: '/reports' });
    expect(healthOf(view, new Date(at(1)))).toBe(HEALTH.off);
  });

  test('the queue starts the job that has waited longest, not the first by name', () => {
    const [first, second] = [agreementOf('a-first'), agreementOf('b-second')];
    const book = bookWith(
      { 'a-first': { pending: { trigger: 'run', at: at(-5) } }, 'b-second': { pending: { trigger: 'run', at: at(-30) } } },
      { wokeAt: at(-1) }
    );
    expect(started({ agreements: [first, second], book })).toEqual(['b-second']);
  });

  test("an agent that ended without answering ends its run as an error, whatever its last line says", () => {
    const book = bookWith({ 'my-prs': { run: runOf('my-prs') } }, { wokeAt: at(-1) });
    const seen = { ...SEEN, agents: ['agent-my-prs'], ended: [{ agentId: 'agent-my-prs', reason: 'max_turns', answer: 'changed: two replies drafted' }] };
    expect(jobOf(decide(input({ agreements: [JOB], book, seen })).book, 'my-prs').history[0]).toMatchObject({
      outcome: 'error',
      line: 'the run stopped (max_turns)'
    });
  });

  test('a brain refresh that answers quiet is recorded quiet', () => {
    const book = bookWith({ [BRAIN]: { run: runOf(BRAIN) } }, { wokeAt: at(-1) });
    const seen = {
      ...SEEN,
      agents: [`agent-${BRAIN}`],
      ended: [{ agentId: `agent-${BRAIN}`, reason: 'answer', answer: 'quiet: nothing to compile' }]
    };
    expect(jobOf(decide(input({ book, seen })).book, BRAIN).history[0]?.outcome).toBe('quiet');
  });

  test("a card's alert counts the alerts this tick already sent toward the day's", () => {
    const book = bookWith({}, { wokeAt: at(-1), day: { day: '2026-12-10', runs: 0, notifications: 9 } });
    const sent = (isCapped: boolean): Effect => ({ kind: 'alert', job: 'my-prs', title: 'my-prs', body: 'stuck', isCapped });
    const speaks = (effects: readonly Effect[]): boolean =>
      cardEnded(input({ agreements: [CARD] }), book, 'weekly-goals', 'weekly-goals-1', 'changed: Proposed "Set the goals"', effects)
        .effects.some((item) => item.kind === 'alert' && item.job === 'weekly-goals');
    expect(speaks([])).toBe(true);
    expect(speaks([sent(true)]), 'the tenth went out already').toBe(false);
    expect(speaks([sent(false)]), 'one the cap never held takes no place').toBe(true);
  });

  test("the day's cap holds back new cards alone: never a briefing, a question or a job that starts failing", () => {
    const day = { day: '2026-12-10', runs: 0, notifications: 10 };
    const brief = agreementOf('brief', { engage: 'always' });
    const ended = (answer: string): Effect[] => {
      const book = bookWith({ brief: { run: runOf('brief') } }, { wokeAt: at(-1), day });
      const seen = { ...SEEN, agents: ['agent-brief'], ended: [{ agentId: 'agent-brief', reason: 'answer', answer }] };
      return effectsOf({ agreements: [brief], book, seen }, 'alert');
    };
    expect(['changed: Send the reply', 'needs-you: which account?', 'error: no answer'].map((answer) => ended(answer).length)).toEqual([1, 1, 1]);

    const card = (state: ResponsibilityState['state'], answer: string): number =>
      cardEnded(input({ agreements: [CARD] }), bookWith({ 'weekly-goals': { state } }, { day }), 'weekly-goals', 'weekly-goals-1', answer)
        .effects.filter((item) => item.kind === 'alert').length;
    expect(card('idle', 'changed: Proposed "Set the goals"')).toBe(0);
    expect(card('idle', 'error: deck broken'), 'it starts failing').toBe(1);
    expect(card('error', 'error: deck broken'), 'it fails again').toBe(0);
  });

  test('an event with data joins a held Run now, which keeps its place and when it first waited', () => {
    const listening = agreementOf('pr-reviews', { schedule: '', on: ['github.pull_request.*'] });
    const book = bookWith(
      { 'pr-reviews': { pending: { trigger: 'run', at: at(-30) } }, reviews: { run: runOf('reviews') } },
      { wokeAt: at(-1) }
    );
    const entry = eventOf('gh-9', 'github.pull_request.opened');
    const withData: InboxEntry = { ...entry, event: { ...entry.event, data: { number: 7 } } };
    const decision = decide(
      input({ agreements: [listening, OTHER], book, seen: { ...SEEN, agents: ['agent-reviews'] }, events: [withData] })
    );
    expect(jobOf(decision.book, 'pr-reviews').pending).toMatchObject({
      trigger: 'run',
      at: at(-30),
      events: [{ data: { number: 7 } }]
    });
  });

  test('a card job waits out settling, whose check a short wake would cut off, but not the brain: it needs no model', () => {
    const yesterday = { 'weekly-goals': { lastRunAt: at(-24 * 60) } };
    const settling = bookWith(yesterday, { wokeAt: at(-1), settleUntil: at(1) });
    expect(effectsOf({ agreements: [CARD], book: settling }, 'card')).toEqual([]);
    expect(effectsOf({ agreements: [CARD], book: { ...settling, settleUntil: at(-1) } }, 'card')).toHaveLength(1);
    const brainRunning = bookWith({ ...yesterday, [BRAIN]: { run: runOf(BRAIN) } }, { wokeAt: at(-1) });
    const seen = { ...SEEN, agents: [`agent-${BRAIN}`] };
    expect(effectsOf({ agreements: [CARD], book: brainRunning, seen }, 'card')).toHaveLength(1);
  });

  test("the runner's last tick before off marks the book off and starts nothing; any tick after clears it, cron's too", () => {
    const off = decide(input({ agreements: [JOB], seen: { ...SEEN, off: true } }));
    expect([off.book.offAt, off.starts]).toEqual([at(0), []]);
    expect(decide(input({ book: off.book, runner: null, seen: undefined })).book.offAt, 'cron').toBeUndefined();
    expect(decide(input({ book: off.book })).book.offAt, 'a runner again').toBeUndefined();
  });

  test('a cron tick after off, then cron stopping, reads stopped, not off', () => {
    const off = decide(input({ agreements: [JOB], seen: { ...SEEN, off: true } }));
    const cron = decide(input({ book: off.book, runner: null, seen: undefined, now: new Date(at(2)) }));
    const viewOf = (book: JobBook, tickedAt: string) =>
      buildView({ tickedAt, book, cards: [], runner: null, needsRunner: () => true, day: '2026-12-10', refreshedAt: '', notes: { sent: 0, cap: 3 }, inbox: { waiting: 0, rejected: 0 }, reportsRoot: '/reports' });
    expect(healthOf(viewOf(off.book, at(0)), new Date(at(30))), 'off and nothing ticked').toBe(HEALTH.off);
    expect(healthOf(viewOf(cron.book, at(2)), new Date(at(3))), 'cron ticking').toBe(HEALTH.noRunner);
    expect(healthOf(viewOf(cron.book, at(2)), new Date(at(30))), 'cron stopped').toBe(HEALTH.stopped);
  });
});

describe('one decision per job', () => {
  const payload = (id: string, job: string): InboxEntry => ({
    event: { v: 1, id, kind: 'review.request', source: 'test', at: at(-1), job, data: { title: 'review-421' } },
    file: `/inbox/${id}.json`
  });
  const ended = (agentId: string): Seen => ({ ...SEEN, ended: [{ agentId, reason: 'answer', answer: 'quiet: done' }] });

  test("a scheduled job's end starts nothing when a tick saw it running; an event while it runs still waits for it", () => {
    expect(started({ agreements: [JOB] }), 'the control: due and idle').toEqual(['my-prs']);
    const live = bookWith({ 'my-prs': { run: runOf('my-prs', { startedAt: at(-1) }) } }, { wokeAt: at(-1) });
    const seen = decide(input({ agreements: [JOB], book: live, seen: { ...SEEN, agents: ['agent-my-prs'] } }));
    expect(jobOf(seen.book, 'my-prs').pending, 'no slot for the run it is running').toBeUndefined();
    const end = decide(input({ agreements: [JOB], book: seen.book, now: new Date(at(1)), seen: ended('agent-my-prs') }));
    expect(end.starts).toEqual([]);
    const evented = decide(input({ agreements: [JOB], book: live, seen: { ...SEEN, agents: ['agent-my-prs'] }, events: [payload('r1', 'my-prs')] }));
    expect(jobOf(evented.book, 'my-prs').pending?.events?.[0]?.data?.title).toBe('review-421');
  });

  test("a wake or the brain's end beside an event for tasks makes one run, and it carries the event", () => {
    const tasks = agreementOf('tasks', { handler: 'tasks', schedule: 'heartbeat', tools: ['proposal_add'], on: ['review.request'] });
    const control = decide(input({ agreements: [tasks], events: [payload('r1', 'tasks')] }));
    expect(control.starts[0]?.events?.[0]?.data?.title, 'the control: the event alone').toBe('review-421');
    const woke = decide(input({ agreements: [tasks], events: [eventOf('w1', 'wake'), payload('r1', 'tasks')] }));
    expect(woke.book.events).toContain('r1');
    expect(woke.starts.map((start) => [start.job, start.events?.[0]?.data?.title])).toEqual([['tasks', 'review-421']]);
    const brainEnded = decide(
      input({
        agreements: [tasks],
        book: bookWith({ [BRAIN]: { run: runOf(BRAIN) } }, { wokeAt: at(-1) }),
        seen: ended(`agent-${BRAIN}`),
        events: [payload('r2', 'tasks')]
      })
    );
    expect(brainEnded.starts.map((start) => [start.job, start.events?.[0]?.data?.title])).toEqual([['tasks', 'review-421']]);
  });

  test('an event for a job past its daily cap waits in its slot with the cap recorded, and starts it the next day', () => {
    const reviews = agreementOf('reviews', { 'runs-per-day': 1, on: ['review.request'] });
    const capped = bookWith({ reviews: { day: '2026-12-10', runsToday: 1, lastRunAt: at(-60) } }, { wokeAt: at(-1) });
    const today = decide(input({ agreements: [reviews], book: capped, events: [payload('r1', 'reviews')] }));
    expect(today.starts).toEqual([]);
    expect(today.book.events).toContain('r1');
    expect(jobOf(today.book, 'reviews').pending?.events?.[0]?.data?.title).toBe('review-421');
    expect(jobOf(today.book, 'reviews').skipped?.why).toBe("today's runs are used up");
    const later = decide(input({ agreements: [reviews], book: today.book, now: new Date(at(5)), lastTickAt: at(4) }));
    expect(later.book.jobs.reviews, 'a later tick that day changes nothing').toEqual(today.book.jobs.reviews);
    const tomorrow = new Date('2026-12-11T05:00:00Z');
    const next = decide(
      input({ agreements: [reviews], book: today.book, now: tomorrow, lastTickAt: '2026-12-11T04:59:00Z', lastUseAt: '2026-12-11T04:59:00Z' })
    );
    expect(next.starts.map((start) => [start.job, start.events?.[0]?.data?.title])).toEqual([['reviews', 'review-421']]);
  });
});

describe('what a cap may not lose', () => {
  const NEXT_DAY = { now: new Date('2026-12-11T05:00:00Z'), lastTickAt: '2026-12-11T04:59:00Z', lastUseAt: '2026-12-11T04:59:00Z' };
  const homeFull = { day: '2026-12-10', runs: 40, notifications: 0 };

  test("a job waiting on another job's end keeps its place past its daily runs, and starts the next day", () => {
    const upstream = agreementOf('upstream');
    const follow = agreementOf('follow', { schedule: '', on: ['job:upstream:changed'], 'runs-per-day': 1 });
    const book = bookWith(
      { upstream: { run: runOf('upstream') }, follow: { day: '2026-12-10', runsToday: 1, lastRunAt: at(-60) } },
      { wokeAt: at(-1) }
    );
    const seen = { ...SEEN, ended: [{ agentId: 'agent-upstream', reason: 'answer', answer: 'changed: moved' }] };
    const today = decide(input({ agreements: [upstream, follow], book, seen }));
    expect(jobOf(today.book, 'follow').pending?.trigger).toBe('job:upstream:changed');
    const next = decide(input({ agreements: [upstream, follow], book: today.book, ...NEXT_DAY }));
    expect(next.starts.map((start) => [start.job, start.trigger])).toContainEqual(['follow', 'job:upstream:changed']);
  });

  test("a lost run's last try waits out the home's cap, a Run now on top of it or not; a clock's run and a bare Run now don't", () => {
    const heldBy = (trigger: string, lastTry?: true) =>
      jobOf(
        decide(
          input({ agreements: [JOB], book: bookWith({ 'my-prs': { pending: { trigger, at: at(-1), ...(lastTry ? { lastTry } : {}) } } }, { wokeAt: at(-1), day: homeFull }) })
        ).book,
        'my-prs'
      ).pending?.trigger;
    expect([heldBy('retry', true), heldBy('run', true), heldBy('schedule'), heldBy('run')]).toEqual(['retry', 'run', undefined, undefined]);
  });

  test("an event landing with another job's end doesn't hide the end, so the run still raises none of its own", () => {
    const pair = [
      agreementOf('one', { schedule: '', on: ['job:two:changed'] }),
      agreementOf('two', { schedule: '', on: ['job:one:changed', 'review.request'] })
    ];
    const book = bookWith({ one: { run: runOf('one') } }, { wokeAt: at(-1) });
    const seen = { ...SEEN, ended: [{ agentId: 'agent-one', reason: 'answer', answer: 'changed: moved' }] };
    const decision = decide(input({ agreements: pair, book, seen, events: [eventOf('r1', 'review.request')] }));
    expect(decision.starts.map((start) => [start.job, start.followUp, start.events?.length])).toEqual([['two', true, 1]]);
  });
});

test("a scout started beside the brain is no follow-up, so its end reaches a job that listens to it", () => {
  const listener = agreementOf('listener', { schedule: '', on: ['job:scout:changed'] });
  const book = bookWith({ scout: { run: runOf('scout', { kind: 'scout', trigger: 'job:brain:started' }) } }, { wokeAt: at(-1) });
  const seen = { ...SEEN, ended: [{ agentId: 'agent-scout', reason: 'answer', answer: 'Sent 1 note: Demo day opens.' }] };
  expect(started({ agreements: [SCOUT, listener], book, seen })).toEqual(['listener']);
});

test('a follow-up cut off mid-run raises no end either, so nothing listening to it starts', () => {
  const loop = agreementOf('loop', { schedule: '', on: ['job:loop:interrupted', 'job:other:changed'] });
  const book = bookWith({ loop: { run: runOf('loop', { trigger: 'job:other:changed', followUp: true }) } }, { wokeAt: at(-1) });
  const decision = decide(input({ agreements: [loop], book, seen: { ...SEEN, off: true } }));
  expect(jobOf(decision.book, 'loop')).toMatchObject({ lastOutcome: 'interrupted' });
  expect(jobOf(decision.book, 'loop').pending).toBeUndefined();
});

test('a tasks job paused on its third failure is not started again by a wake in the same tick', () => {
  const tasks = agreementOf('tasks', { handler: 'tasks', schedule: 'heartbeat', until: '2027-01-10' });
  const failed = { runId: 'old', at: at(-60), outcome: 'error' as const, line: 'down' };
  const history = [failed, { ...failed, runId: 'older' }];
  const book = bookWith({ tasks: { run: runOf('tasks', { kind: 'tasks' }), history } }, { wokeAt: at(-1) });
  const seen = { ...SEEN, ended: [{ agentId: 'agent-tasks', reason: 'answer', answer: 'error: down' }] };
  const decision = decide(input({ agreements: [tasks], book, seen, events: [eventOf('w1', 'wake')] }));
  expect(decision.effects).toContainEqual({ kind: 'status', job: 'tasks', status: 'paused' });
  expect(decision.starts).toEqual([]);
});

describe('what a waiting slot remembers', () => {
  const cron = { runner: null, seen: undefined };
  const withData = (id: string, kind: string, job: string, data: Record<string, string>): InboxEntry => {
    const entry = eventOf(id, kind, job);
    return { ...entry, event: { ...entry.event, data } };
  };

  test('a bare Run now on a job already waiting on its clock takes the slot ahead of older waiters', () => {
    const jobs = [agreementOf('earlier'), agreementOf('reviews')];
    const queued = bookWith(
      { earlier: { pending: { trigger: 'schedule', at: at(-20) } }, reviews: { pending: { trigger: 'schedule', at: at(-5) } } },
      { wokeAt: at(-1) }
    );
    const held = decide(input({ agreements: jobs, book: queued, events: [eventOf('button', 'run', 'reviews')], ...cron }));
    expect(jobOf(held.book, 'reviews').pending).toEqual({ trigger: 'run', force: true, at: at(-5) });
    const next = decide(input({ agreements: jobs, book: held.book }));
    expect(next.starts.map((start) => [start.job, start.trigger])).toEqual([['reviews', 'run']]);
  });

  test('a wake held while settling passes the tasks gate when it starts, though a clock was waiting first', () => {
    const queued = bookWith({ tasks: { fingerprint: 'fp-same', pending: { trigger: 'interval', at: at(-5) } } }, { wokeAt: at(-1) });
    const settling = decide(
      input({ agreements: [TASKS], book: queued, lastTickAt: at(-12), tasksFingerprint: 'fp-same', events: [eventOf('w', 'wake')] })
    );
    expect(settling.starts).toEqual([]);
    expect(jobOf(settling.book, 'tasks').pending).toMatchObject({ force: true, at: at(-5) });
    const later = decide(
      input({ agreements: [TASKS], book: settling.book, tasksFingerprint: 'fp-same', now: new Date(at(3)), lastTickAt: at(2) })
    );
    expect(later.starts.map((start) => start.job)).toEqual(['tasks']);
  });

  test('an event whose kind reads like a clock still passes the tasks gate after it waited, with its data', () => {
    const tasks = agreementOf('tasks', { handler: 'tasks', schedule: 'heartbeat', on: ['interval'] });
    const book = bookWith({ tasks: { fingerprint: 'fp-same' } }, { wokeAt: at(-1) });
    const held = decide(
      input({ agreements: [tasks], book, tasksFingerprint: 'fp-same', events: [withData('ext', 'interval', 'tasks', { ticket: 'one' })], ...cron })
    );
    const next = decide(input({ agreements: [tasks], book: held.book, tasksFingerprint: 'fp-same' }));
    expect(next.starts.map((start) => start.events?.[0]?.data?.ticket)).toEqual(['one']);
  });

  test("an event carrying data never reaches the scout, whose input stays public; it's logged as unwanted", () => {
    const decision = decide(input({ agreements: [SCOUT], events: [withData('s-1', 'review.request', 'scout', { ticket: 'private' })] }));
    expect(decision.starts).toEqual([]);
    expect(decision.effects).toContainEqual({ kind: 'log', line: 'nobody wants event s-1 (review.request for scout)' });
  });

  test('a scout that sent a note changed something, though it went on after its line; one that sent none is quiet', () => {
    const saying = (answer: string) => {
      const book = bookWith({ scout: { run: runOf('scout', { kind: 'scout' }) } }, { wokeAt: at(-1) });
      const seen = { ...SEEN, ended: [{ agentId: 'agent-scout', reason: 'answer', answer }] };
      const { lastOutcome, lastLine } = jobOf(decide(input({ agreements: [SCOUT], book, seen })).book, 'scout');
      return [lastOutcome, lastLine];
    };
    expect(saying('**Sent 1 note: Demo day opens.**\n\nLeft out:\n- The pricing page, unchanged')).toEqual(['changed', 'Sent 1 note: Demo day opens.']);
    expect(saying('No note worth sending. Two were sent last week.')).toEqual(['quiet', 'No note worth sending. Two were sent last week.']);
  });

  test("a scout that stopped without answering is an error, whatever its last line claims", () => {
    const book = bookWith({ scout: { run: runOf('scout', { kind: 'scout' }) } }, { wokeAt: at(-1) });
    const seen = { ...SEEN, ended: [{ agentId: 'agent-scout', reason: 'max_turns', answer: 'changed: drafted' }] };
    const decision = decide(input({ agreements: [SCOUT], book, seen }));
    expect(jobOf(decision.book, 'scout').history.map((record) => record.outcome)).toEqual(['error']);
  });
});

describe('a heartbeat that runs only checks', () => {
  const BRIEF = agreementOf('brief', { schedule: '0 5 * * *', on: ['sync.completed'] });
  const checks = { checks: true, runner: null, seen: undefined };
  const yesterday = { lastRunAt: at(-24 * 60) };

  test('posts its cards, passes over work that needs a model, and keeps none of it waiting', () => {
    const decision = decide(
      input({
        ...checks,
        agreements: [CARD, BRIEF, TASKS, SCOUT],
        events: [eventOf('e-1', 'sync.completed')],
        refresh: { refreshedAt: '', why: 'never refreshed' },
        book: bookWith({
          'weekly-goals': { lastRunAt: at(-48 * 60) },
          brief: { ...yesterday, pending: { trigger: 'schedule', at: at(-30) } },
          [BRAIN]: { pending: { trigger: 'interval', at: at(-30) } }
        })
      })
    );
    expect(decision.effects.flatMap((item) => (item.kind === 'card' ? [item.job] : []))).toEqual(['weekly-goals']);
    expect(decision.starts).toEqual([]);
    expect(Object.values(decision.book.jobs).filter(({ pending }) => pending)).toEqual([]);
    expect(jobOf(decision.book, 'brief').passedAt).toBe(at(0));
  });

  test('a runner that takes over starts nothing that came due before it, and the job at its next turn', () => {
    const passed = decide(input({ ...checks, agreements: [BRIEF], book: bookWith({ brief: yesterday }, { wokeAt: at(-1) }) })).book;
    expect(started({ agreements: [BRIEF], book: passed, lastTickAt: at(1), now: new Date(at(2)) })).toEqual([]);
    const tomorrow = 24 * 60;
    expect(started({ agreements: [BRIEF], book: passed, lastTickAt: at(tomorrow - 1), now: new Date(at(tomorrow)) })).toEqual(['brief']);
  });

  test('beside a live runner it passes nothing over, since that one will take the work', () => {
    const decision = decide(input({ checks: true, seen: undefined, agreements: [BRIEF], book: bookWith({ brief: yesterday }) }));
    expect(jobOf(decision.book, 'brief')).toMatchObject({ pending: { trigger: 'schedule' } });
  });

  test("a run its Claude session left behind ends, and isn't tried again", () => {
    const book = bookWith({ brief: { run: runOf('brief') } }, { wokeAt: at(-1) });
    const decision = decide(input({ ...checks, runner: { ...RUNNER, live: false }, agreements: [BRIEF], book }));
    expect(jobOf(decision.book, 'brief')).toMatchObject({ lastOutcome: 'interrupted' });
    expect(jobOf(decision.book, 'brief').lastLine).not.toContain('trying once more');
    expect(jobOf(decision.book, 'brief').run).toBeUndefined();
    expect(jobOf(decision.book, 'brief').pending).toBeUndefined();
  });

  test('just after the Mac wakes it lets nothing go, since a runner may not have beaten yet; that runner then takes the work', () => {
    const asleep = { ...checks, runner: { ...RUNNER, live: false }, agreements: [BRIEF], lastTickAt: at(-600) };
    const woken = decide(input({ ...asleep, book: bookWith({ brief: yesterday }) })).book;
    expect(jobOf(woken, 'brief')).toMatchObject({ pending: { trigger: 'schedule' } });
    expect(jobOf(woken, 'brief').passedAt).toBeUndefined();
    expect(started({ agreements: [BRIEF], book: woken, lastTickAt: at(2), now: new Date(at(3)) })).toEqual(['brief']);
    const nobody = decide(input({ ...asleep, book: woken, lastTickAt: at(2), now: new Date(at(3)) })).book;
    expect(jobOf(nobody, 'brief').pending).toBeUndefined();
    expect(jobOf(nobody, 'brief').passedAt).toBe(at(3));
  });
});

describe('a job whose file is gone', () => {
  test('keeps nothing once no run of it is live, so a new job of its name starts fresh; a live run and the brain stay', () => {
    const record = { runId: 'old-1', at: at(-60), outcome: 'quiet' as const, line: 'nothing new' };
    const book = bookWith(
      {
        gone: { lastRunAt: at(-60), armedAt: at(-120), history: [record] },
        going: { run: runOf('going') },
        [BRAIN]: { lastRunAt: at(-60) },
        reviews: { lastRunAt: at(-60) }
      },
      { wokeAt: at(-1) }
    );
    const running = { ...SEEN, agents: ['agent-going'] };
    const decision = decide(input({ agreements: [OTHER], book, defined: ['reviews'], seen: running }));
    expect(Object.keys(decision.book.jobs).sort()).toEqual([BRAIN, 'going', 'reviews'].sort());
    const ended = { ...SEEN, ended: [{ agentId: 'agent-going', reason: 'answer', answer: 'quiet: done' }] };
    const after = decide(input({ agreements: [OTHER], book: decision.book, defined: ['reviews'], seen: ended }));
    expect(Object.keys(after.book.jobs).sort(), 'once its run is recorded').toEqual([BRAIN, 'reviews'].sort());
  });

  test('a run whose file broke or went under it still tells you what it needs, and stays quiet when it needs nothing', () => {
    const end = (answer: string) => {
      const seen = { ...SEEN, ended: [{ agentId: 'agent-going', reason: 'answer', answer }] };
      return decide(input({ book: bookWith({ going: { run: runOf('going') } }), defined: ['going'], seen }));
    };
    const asked = end('needs-you: renew the API key');
    expect(jobOf(asked.book, 'going')).toMatchObject({ state: 'needs-you', lastLine: 'renew the API key' });
    expect(asked.effects.filter(({ kind }) => kind === 'result')).toMatchObject([{ job: 'going', line: 'renew the API key' }]);
    expect(end('quiet: nothing new').effects.filter(({ kind }) => kind === 'result')).toEqual([]);
  });

  test("a file that doesn't read still defines its job, so a typo never wipes its history", () => {
    const book = bookWith({ broken: { lastRunAt: at(-60) } }, { wokeAt: at(-1) });
    expect(Object.keys(decide(input({ book, defined: ['broken'] })).book.jobs)).toContain('broken');
  });
});
