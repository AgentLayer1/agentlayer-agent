import { expect, test } from 'bun:test';
import { TIMEZONE } from '@/config';
import { nextMorning, todayDate } from '@/shared/date';
import { EMPTY_LEDGER, parseLedger, type ProposalLedger } from './ledger';
import {
  addProposals,
  BACKLOG,
  decide,
  expiredLately,
  isRunCard,
  proposalCards,
  type ProposalInput,
  retireProposals,
  settleLane,
  showingNow,
  swapProposals,
  sweepDeck
} from './rules';

const NOW = new Date('2026-11-20T10:00:00+08:00');

const input = (source: string, title = `Do ${source}`): ProposalInput => ({
  source,
  title,
  trigger: 'Something happened',
  quote: '',
  detail: 'It does the thing and stops.',
  reach: 'Drafts only.',
  estimate: '5m',
  due: '',
  prompt: `Secret prompt for ${source}`
});

const counter = () => {
  let next = 0;
  return () => `p-${(next++).toString(36)}`;
};

const withTwo = (): ProposalLedger =>
  addProposals(EMPTY_LEDGER, [input('task:aa-001'), input('sync')], NOW, '', counter()).ledger;

test('adds proposals in order, waiting, with ids of their own', () => {
  const { added, refused } = addProposals(EMPTY_LEDGER, [input('task:aa-001'), input('sync')], NOW, '', counter());
  expect(added.map(({ id, source, state }) => [id, source, state])).toEqual([
    ['p-0', 'task:aa-001', 'waiting'],
    ['p-1', 'sync', 'waiting']
  ]);
  expect(refused).toEqual([]);
});

test('refuses a source that is already proposed, even twice in one call', () => {
  const { added, refused } = addProposals(withTwo(), [input('sync'), input('gh:acme/app#7'), input('gh:acme/app#7')], NOW);
  expect(added.map(({ source }) => source)).toEqual(['gh:acme/app#7']);
  expect(refused.map(({ source, reason }) => [source, reason])).toEqual([
    ['sync', 'already proposed'],
    ['gh:acme/app#7', 'already proposed']
  ]);
});

test('a started source rests a day and a dismissed one a week', () => {
  const started = decide(withTwo(), 'p-0', 'start', NOW);
  const dismissed = started.outcome === 'decided' ? decide(started.ledger, 'p-1', 'dismiss', NOW) : started;
  if (dismissed.outcome !== 'decided') {
    throw new Error('expected both decisions to land');
  }
  const again = [input('task:aa-001'), input('sync')];
  const nextDay = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
  const nextWeek = new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000);
  expect(addProposals(dismissed.ledger, again, NOW).refused.map(({ reason }) => reason)).toEqual([
    'started in the last day',
    'dismissed by the operator'
  ]);
  expect(addProposals(dismissed.ledger, again, nextDay).refused.map(({ reason }) => reason)).toEqual([
    'dismissed by the operator'
  ]);
  expect(addProposals(dismissed.ledger, again, nextWeek).refused).toEqual([]);
});

test('a source naming a moment is dismissed for good, and the next moment is a card of its own', () => {
  const commit = input('review:acme/app#7@abc1234:');
  const inTwoMonths = new Date(NOW.getTime() + 60 * 24 * 60 * 60 * 1000);
  const dismissedThenPruned = (card: ProposalInput): ProposalLedger => {
    const dismissed = decide(addProposals(EMPTY_LEDGER, [card], NOW, '', () => 'p-0').ledger, 'p-0', 'dismiss', NOW);
    if (dismissed.outcome !== 'decided') {
      throw new Error('expected the dismissal to land');
    }
    return addProposals(dismissed.ledger, [], inTwoMonths).ledger;
  };
  const mail = input('mail:ada@acme.com');
  expect(addProposals(dismissedThenPruned(mail), [mail], inTwoMonths).added, 'an address is no moment').toHaveLength(1);
  const pruned = dismissedThenPruned(commit);
  expect(addProposals(pruned, [commit], inTwoMonths).refused.map(({ reason }) => reason)).toEqual([
    'dismissed by the operator'
  ]);
  const added = (source: string) => addProposals(pruned, [input(source)], inTwoMonths).added.length;
  expect(added('review:acme/app#7@def5678:'), 'a push').toBe(1);
  expect(added('review:acme/app#7@abc1234:unsent'), 'another card at that commit').toBe(0);
  expect(added('ci:acme/app#7@abc1234'), "another lane's").toBe(1);
  const reply = dismissedThenPruned(input('replies:acme/app#7@2026-11-19T09:00:00Z'));
  const older = { ...input('replies:acme/app#7@2026-11-18T09:00:00Z'), newsAt: '2026-11-18T09:00:00Z' };
  expect(addProposals(reply, [older], inTwoMonths).added, 'the newer thread resolved, leaving an older one').toEqual([]);

  const news = (hours: number) => ({ ...commit, newsAt: new Date(NOW.getTime() + hours * 60 * 60 * 1000).toISOString() });
  expect(addProposals(pruned, [news(-1)], inTwoMonths).added, 'news from before the dismissal').toEqual([]);
  const [back] = addProposals(pruned, [news(1)], inTwoMonths).added;
  expect(back?.source, 'news since brings it back').toBe(commit.source);
  expect(back).not.toHaveProperty('newsAt');
});

test(`refuses past ${BACKLOG} waiting`, () => {
  const many = Array.from({ length: BACKLOG + 2 }, (_, index) => input(`task:aa-${index}`));
  const { added, refused } = addProposals(EMPTY_LEDGER, many, NOW);
  expect(added).toHaveLength(BACKLOG);
  expect(refused.map(({ reason }) => reason)).toEqual([`${BACKLOG} of yours are already waiting`, `${BACKLOG} of yours are already waiting`]);
});

test("the deck has no limit of its own: the cap is per responsibility, and each retires only its own cards", () => {
  const many = Array.from({ length: BACKLOG }, (_, index) => input(`task:aa-${index}`));
  const tasks = addProposals(EMPTY_LEDGER, many, NOW, 'tasks', counter()).ledger;
  const fromAnother = addProposals(tasks, [input('gh:acme/app#7')], NOW, 'pr-replies');
  expect(fromAnother.added.map(({ responsibility }) => responsibility)).toEqual(['pr-replies']);
  expect(addProposals(tasks, [input('task:bb-1')], NOW, 'tasks').refused[0]?.reason).toBe(`${BACKLOG} of tasks are already waiting`);
  const theirs = fromAnother.added[0]?.id ?? '';
  expect(retireProposals(fromAnother.ledger, [{ id: theirs, reason: 'stale' }], NOW, 'tasks').refused).toEqual([
    { id: theirs, reason: 'it belongs to pr-replies' }
  ]);
  expect(showingNow(fromAnother.ledger, NOW).map(({ responsibility }) => responsibility)).toContain('pr-replies');
});

test('a proposal is decided once, so a second Start changes nothing', () => {
  const first = decide(withTwo(), 'p-0', 'start', NOW);
  expect(first.outcome).toBe('decided');
  const second = first.outcome === 'decided' ? decide(first.ledger, 'p-0', 'start', NOW) : first;
  expect(second.outcome).toBe('already');
  expect(decide(withTwo(), 'p-9', 'start', NOW).outcome).toBe('unknown');
});

test('Later puts a proposal off until the next 08:00 in the home timezone', () => {
  const localTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: TIMEZONE, hourCycle: 'h23' });
  const instants = ['2026-11-20T00:30:00Z', '2026-11-20T07:59:00Z', '2026-11-20T12:00:00Z', '2026-11-20T23:30:00Z'];
  instants.forEach((iso) => {
    const now = new Date(iso);
    const morning = nextMorning(now);
    expect(localTime(morning)).toBe('08:00:00');
    expect(Date.parse(morning)).toBeGreaterThan(now.getTime());
    // 25 hours on a day the clocks go back.
    expect(Date.parse(morning) - now.getTime()).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
  });
  const later = decide(withTwo(), 'p-0', 'later', NOW);
  if (later.outcome !== 'decided') {
    throw new Error('expected Later to land');
  }
  expect(showingNow(later.ledger, NOW).map(({ id }) => id)).toEqual(['p-1']);
  expect(later.item.decidedAt, 'still waiting, so nothing is decided yet, as with a note').toBe('');
  const back = new Date(Date.parse(later.item.laterUntil));
  expect(showingNow(later.ledger, back).map(({ id }) => id)).toEqual(['p-0', 'p-1']);
});

test('what a surface is given never carries a prompt or a source', () => {
  const cards = proposalCards(withTwo());
  expect(cards).toHaveLength(2);
  expect(JSON.stringify(cards)).not.toContain('Secret prompt');
  expect(cards.every((card) => !('source' in card) && !('prompt' in card))).toBe(true);
});

test("a ledger written before Skip became Dismiss reads its skipped proposals as dismissed", () => {
  const [proposal] = withTwo().proposals;
  expect(parseLedger({ proposals: [{ ...proposal, state: 'skipped' }] }).proposals[0]?.state).toBe('dismissed');
});

test('a ledger read back keeps what it can and drops what it cannot use', () => {
  const ledger = withTwo();
  const broken = { ...ledger.proposals[0], prompt: 42 };
  const parsed = parseLedger({ proposals: [broken, ledger.proposals[1], 'junk'] });
  expect(parsed.proposals.map(({ id }) => id)).toEqual(['p-1']);
  expect(parseLedger('nonsense')).toEqual(EMPTY_LEDGER);
});

test('retiring withdraws a showing proposal, whose source can come straight back', () => {
  const { ledger, retired, refused } = retireProposals(withTwo(), [{ id: 'p-0', reason: 'outranked' }], NOW);
  expect(retired).toEqual([{ id: 'p-0', title: 'Do task:aa-001', reason: 'outranked' }]);
  expect(refused).toEqual([]);
  expect(showingNow(ledger, NOW).map(({ id }) => id)).toEqual(['p-1']);
  expect(addProposals(ledger, [input('task:aa-001')], NOW).added).toHaveLength(1);
});

test('a retired card leaves the ledger after a week, while a decided one stays for the rules that read it', () => {
  const retired = retireProposals(withTwo(), [{ id: 'p-0', reason: 'outranked' }], NOW).ledger;
  const dismissed = decide(retired, 'p-1', 'dismiss', NOW);
  if (dismissed.outcome !== 'decided') {
    throw new Error('the fixture decision should apply');
  }
  const kept = (days: number) =>
    addProposals(dismissed.ledger, [], new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000)).ledger.proposals.map(({ id, state }) => [id, state]);
  expect(kept(6)).toEqual([
    ['p-0', 'retired'],
    ['p-1', 'dismissed']
  ]);
  expect(kept(8)).toEqual([['p-1', 'dismissed']]);
});

test('retiring refuses what the operator owns: one put off, one decided, one unknown', () => {
  const later = decide(withTwo(), 'p-0', 'later', NOW);
  const started = later.outcome === 'decided' ? decide(later.ledger, 'p-1', 'start', NOW) : later;
  if (started.outcome !== 'decided') {
    throw new Error('the fixture decisions should apply');
  }
  const reasons = ['p-0', 'p-1', 'p-9'].map((id) => ({ id, reason: 'x' }));
  const { ledger, retired, refused } = retireProposals(started.ledger, reasons, NOW);
  expect(retired).toEqual([]);
  expect(refused).toEqual([
    { id: 'p-0', reason: 'put off by the operator' },
    { id: 'p-1', reason: 'already started' },
    { id: 'p-9', reason: 'no such proposal' }
  ]);
  expect(ledger).toBe(started.ledger);
});

test("a card another job posted gives way only to a newer one waiting on the same task", () => {
  const taskOf = (source: string) => {
    const [id] = /aa-00\d/.exec(source) ?? [];
    return id ? { id, isClosed: false, isPressing: false, updated: '' } : undefined;
  };
  const post = (ledger: ProposalLedger, source: string, day: number, id: string, by = '') => addProposals(ledger, [input(source)], DAYS(day), by, () => id).ledger;
  const old = post(EMPTY_LEDGER, 'task:aa-001', 0, 'p-old');
  const deck = post(post(post(old, 'tasks:aa-001-next', 1, 'p-new', 'tasks'), 'task:aa-002', 1, 'p-other'), 'sync', 1, 'p-sync');
  const retire = (id: string, coveredBy?: string) => retireProposals(deck, [{ id, reason: 'overtaken', coveredBy }], DAYS(2), 'tasks', taskOf);
  expect(retire('p-old', 'p-new').retired.map(({ id }) => id)).toEqual(['p-old']);
  expect(retire('p-old').refused).toEqual([{ id: 'p-old', reason: 'it belongs to a session of yours' }]);
  const refused = [retire('p-new', 'p-old'), retire('p-old', 'p-other'), retire('p-sync', 'p-new'), retire('p-old', 'p-none'), retire('p-old', 'p-old')];
  expect(refused.map(({ retired }) => retired)).toEqual([[], [], [], [], []]);
  const put = decide(deck, 'p-old', 'later', DAYS(2));
  const away = put.outcome === 'decided' ? put.ledger : EMPTY_LEDGER;
  expect(retireProposals(away, [{ id: 'p-old', reason: 'x', coveredBy: 'p-new' }], DAYS(2), 'tasks', taskOf).refused[0]?.reason).toBe('put off by the operator');
});

test("a lane its owner's code settles takes no backlog slot, replaces a card put off, and leaves the rest of the owner's cards", () => {
  const runs = (proposal: { source: string }): boolean => proposal.source.startsWith('run:');
  const full = addProposals(EMPTY_LEDGER, Array.from({ length: BACKLOG }, (_, index) => input(`task:aa-${index}`)), NOW, 'nova', counter());
  const first = settleLane(full.ledger, 'nova', runs, [input('run:r1')], NOW, () => 'p-run1');
  expect(first.proposals.filter(runs).map(({ source }) => source), 'a full backlog still takes the lane card').toEqual(['run:r1']);
  const putOff = decide(first, 'p-run1', 'later', NOW);
  if (putOff.outcome !== 'decided') {
    throw new Error('the fixture decision should apply');
  }
  const settled = settleLane(putOff.ledger, 'nova', runs, [input('run:r2')], NOW);
  const waiting = settled.proposals.filter(({ state }) => state === 'waiting').map(({ source }) => source);
  expect(waiting.filter((source) => source.startsWith('run:')), 'put off, it is still replaced').toEqual(['run:r2']);
  expect(waiting.filter((source) => source.startsWith('task:')), "the owner's other cards stay").toHaveLength(BACKLOG);
  expect(settleLane(settled, 'nova', runs, [input('run:r2')], NOW).proposals.filter(runs), 'the same card posts once').toHaveLength(2);
});

test("a job's run card never takes one of its backlog slots", () => {
  const withRun = settleLane(EMPTY_LEDGER, 'nova', isRunCard, [input('run:r1')], NOW, () => 'p-run1');
  const { added } = addProposals(withRun, Array.from({ length: BACKLOG }, (_, index) => input(`task:aa-${index}`)), NOW, 'nova', counter());
  expect(added).toHaveLength(BACKLOG);
});

test("an older ledger reads folder as '', and drops a workspace it had", () => {
  const { ledger } = addProposals(EMPTY_LEDGER, [input('sync')], NOW, '', counter());
  const old = JSON.parse(JSON.stringify(ledger)) as { proposals: Record<string, unknown>[] };
  old.proposals.forEach((proposal) => {
    delete proposal.folder;
    proposal.workspace = 'Code Reviews';
  });
  const [read] = parseLedger(old).proposals;
  expect([read?.id, read?.folder]).toEqual(['p-0', '']);
  expect(read, 'a workspace an older ledger stored is dropped').not.toHaveProperty('workspace');
});

test('a swap retires first, so a full backlog still takes the new card, and never grows past its cap', () => {
  const full = addProposals(
    EMPTY_LEDGER,
    Array.from({ length: BACKLOG }, (_, index) => input(`task:aa-${index}`)),
    NOW,
    '',
    counter()
  ).ledger;
  const swapped = swapProposals(full, [input('task:bb-1'), input('task:cc-1')], [{ id: 'p-0', reason: 'the task closed' }], NOW);
  expect(swapped.added.map(({ source }) => source)).toEqual(['task:bb-1']);
  expect(swapped.retired.map(({ id }) => id)).toEqual(['p-0']);
  expect(swapped.ledger.proposals.filter(({ state }) => state === 'waiting')).toHaveLength(BACKLOG);
});

const DAYS = (count: number): Date => new Date(NOW.getTime() + count * 24 * 60 * 60 * 1000);
const NO_TASK = (): undefined => undefined;
const NONE_KEPT = (): boolean => false;
const statesOf = (ledger: ProposalLedger): string[] => ledger.proposals.map(({ state }) => state);

test('a card nobody answered expires after a week on show, a session\'s own included', () => {
  expect(statesOf(sweepDeck(withTwo(), NO_TASK, NONE_KEPT, DAYS(6.9)))).toEqual(['waiting', 'waiting']);
  const swept = sweepDeck(withTwo(), NO_TASK, NONE_KEPT, DAYS(7));
  expect(statesOf(swept)).toEqual(['expired', 'expired']);
  expect(proposalCards(swept)).toEqual([]);
  expect(decide(swept, 'p-0', 'start', DAYS(7)).outcome, 'a tap on a surface that still shows it').toBe('already');
});

test('the sweep keeps a card with a date on it, one put off, a run\'s own and those a job\'s code keeps true', () => {
  const cards = [input('task:aa-001'), { ...input('call:bank'), due: 'due Sat' }, input('sync'), input('run:brief-1'), { ...input('task:aa-009'), due: 'due 13 Jan' }];
  const ledger = addProposals(EMPTY_LEDGER, cards, NOW, '', counter()).ledger;
  const put = decide(ledger, 'p-2', 'later', DAYS(6.5));
  if (put.outcome !== 'decided') {
    throw new Error('expected Later to land');
  }
  const pressing = () => ({ id: 'aa-001', isClosed: false, isPressing: true, updated: '' });
  expect(statesOf(sweepDeck(put.ledger, (source) => (source === 'task:aa-001' ? pressing() : undefined), NONE_KEPT, DAYS(8)))).toEqual([
    'waiting',
    'waiting',
    'waiting',
    'waiting',
    'waiting'
  ]);
  const owned = addProposals(EMPTY_LEDGER, [input('ci:acme')], NOW, 'ci', counter()).ledger;
  expect(statesOf(sweepDeck(owned, NO_TASK, (job) => job === 'ci', DAYS(30)))).toEqual(['waiting']);
});

test('a card put off is on show again from when it came back, not from when it was made', () => {
  const put = decide(withTwo(), 'p-0', 'later', NOW);
  if (put.outcome !== 'decided') {
    throw new Error('expected Later to land');
  }
  expect(statesOf(sweepDeck(put.ledger, NO_TASK, NONE_KEPT, DAYS(7.01)))).toEqual(['waiting', 'expired']);
  expect(statesOf(sweepDeck(put.ledger, NO_TASK, NONE_KEPT, DAYS(8)))).toEqual(['expired', 'expired']);
});

test('a card whose task closed retires at once, put off or not', () => {
  const closed = () => ({ id: 'aa-001', isClosed: true, isPressing: false, updated: '' });
  expect(statesOf(sweepDeck(withTwo(), closed, NONE_KEPT, DAYS(0.1)))).toEqual(['retired', 'retired']);
});

test('an expired source rests two weeks, unless what it is about changed since; a dismissal still holds', () => {
  const swept = sweepDeck(withTwo(), NO_TASK, NONE_KEPT, DAYS(7));
  const again = (days: number, updated = '', isPressing = false) =>
    addProposals(swept, [{ ...input('task:aa-001'), task: { id: 'aa-001', isClosed: false, isPressing, updated } }], DAYS(days)).refused.map(({ reason }) => reason);
  expect(again(8)).toEqual(['left unanswered for a week, and unchanged since']);
  expect(again(8, todayDate(DAYS(6))), 'changed the day before it expired').toHaveLength(1);
  expect(again(8, todayDate(DAYS(7))), 'changed the day it expired').toEqual([]);
  expect(again(9, todayDate(DAYS(8)))).toEqual([]);
  expect(again(8, '', true), 'its task came to press').toEqual([]);
  expect(again(22)).toEqual([]);
  const dismissed = decide(withTwo(), 'p-0', 'dismiss', NOW);
  if (dismissed.outcome !== 'decided') {
    throw new Error('expected Dismiss to land');
  }
  const changed = { ...input('task:aa-001'), task: { id: 'aa-001', isClosed: false, isPressing: true, updated: todayDate(DAYS(2)) } };
  expect(addProposals(dismissed.ledger, [changed], DAYS(3)).refused.map(({ reason }) => reason)).toEqual(['dismissed by the operator']);
});

test('the sweep forgets what the deck no longer keeps, on a deck nothing else writes to', () => {
  const dismissed = decide(withTwo(), 'p-0', 'dismiss', NOW);
  const ledger = dismissed.outcome === 'decided' ? dismissed.ledger : EMPTY_LEDGER;
  expect(sweepDeck(ledger, NO_TASK, NONE_KEPT, DAYS(1)).proposals).toHaveLength(2);
  expect(sweepDeck(ledger, NO_TASK, NONE_KEPT, DAYS(60)).proposals.map(({ id }) => id)).not.toContain('p-0');
});

test('what expired in the last day is named once, and an expired card survives a reread of the ledger', () => {
  const swept = sweepDeck(withTwo(), NO_TASK, NONE_KEPT, DAYS(7));
  expect(expiredLately(swept, DAYS(7.5))).toEqual(['Do task:aa-001', 'Do sync']);
  expect(expiredLately(swept, DAYS(8.1))).toEqual([]);
  expect(statesOf(parseLedger(JSON.parse(JSON.stringify(swept))))).toEqual(['expired', 'expired']);
});

test('a card with a draft takes the place of the one waiting on its task, keeping its Later time, but never of one with a draft', () => {
  const task = { id: 'aa-001', isClosed: false, isPressing: false, updated: '' };
  const ready = { ...input('task:aa-001', 'Read the reply'), task, draft: 'reports/drafts/2026-11-20-aa-001-reply.md' };
  const taken = addProposals(withTwo(), [ready], NOW, 'prep', () => 'p-new');
  expect(taken.added.map(({ title }) => title)).toEqual(['Read the reply']);
  expect(statesOf(taken.ledger)).toEqual(['retired', 'waiting', 'waiting']);
  expect(proposalCards(taken.ledger).find(({ id }) => id === 'p-new')?.draft).toBe(ready.draft);
  expect(addProposals(taken.ledger, [ready], NOW, 'prep').refused.map(({ reason }) => reason)).toEqual(['already proposed']);
  const put = decide(withTwo(), 'p-0', 'later', NOW);
  const later = put.outcome === 'decided' ? put.ledger : EMPTY_LEDGER;
  const review = addProposals(EMPTY_LEDGER, [input('review:acme/app#7@abc1234:')], NOW, 'pr-reviews', counter()).ledger;
  const stray = addProposals(review, [{ ...input('review:acme/app#7@abc1234:'), draft: ready.draft }], NOW, 'prep');
  expect(statesOf(stray.ledger), 'a card code keeps is never taken over').toEqual(['waiting']);
  const putOff = addProposals(later, [ready], NOW, 'prep');
  expect(statesOf(putOff.ledger)).toEqual(['retired', 'waiting', 'waiting']);
  expect(putOff.added[0]?.laterUntil, 'still away until the time the operator chose').toBe(later.proposals[0]?.laterUntil);
  expect(putOff.added[0]?.laterUntil).not.toBe('');
  const { task: _none, ...noTask } = ready;
  expect(addProposals(withTwo(), [noTask], NOW, 'prep').added, 'a source with no task behind it is left alone').toEqual([]);
});
