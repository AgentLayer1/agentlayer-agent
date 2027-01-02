import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { addProposals, decide } from '@/proposals/rules';
import { EMPTY_LEDGER, readProposalLedger, type ProposalLedger } from '@/proposals/ledger';
import { askAboutTrial, postRoutineCard, routineCard } from '@/responsibilities/cards';
import { EMPTY_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { loadAll } from '@/responsibilities/load';
import { validate, type Agreement, type Fields } from '@/responsibilities/schema';

const CARD_JOB: Fields = {
  title: 'Weekly goals',
  owns: 'The week gets its goals',
  status: 'active',
  handler: 'card',
  schedule: '0 8 * * 1',
  'done-when': 'the card is up',
  card: 'Set this week’s goals',
  prompt: 'Run /<plugin>:goals week interview.'
};

const agreementOf = (fields: Fields): Agreement => {
  const loaded = validate('weekly-goals', fields, 'Posts a card.', []);
  if (loaded.kind !== 'valid') {
    throw new Error(loaded.errors.join('; '));
  }
  return loaded.agreement;
};

const MONDAY = new Date('2026-12-14T00:05:00Z');

describe('a card job', () => {
  test('needs the card it posts and the prompt Start opens, and runs on its own clock', () => {
    const { card: _card, ...noCard } = CARD_JOB;
    expect(validate('weekly-goals', noCard, 'x', []).kind).toBe('invalid');
    expect(validate('weekly-goals', { ...CARD_JOB, schedule: 'heartbeat' }, 'x', []).kind).toBe('invalid');
    expect(validate('weekly-goals', CARD_JOB, 'x', []).kind).toBe('valid');
  });

  test("posts its card once a day, badged with its name, the plugin named in its prompt", () => {
    const agreement = agreementOf(CARD_JOB);
    expect(routineCard(agreement, MONDAY)).toMatchObject({ source: 'routine:weekly-goals:2026-12-14', title: 'Set this week’s goals' });
    expect(routineCard(agreement, MONDAY).prompt).not.toContain('<plugin>');
    expect(postRoutineCard(agreement, MONDAY)).toBe('changed: Proposed "Set this week’s goals"');
    expect(postRoutineCard(agreement, MONDAY)).toStartWith('quiet:');
    const posted = readProposalLedger().proposals.filter((proposal) => proposal.source === 'routine:weekly-goals:2026-12-14');
    expect(posted.map((proposal) => proposal.responsibility)).toEqual(['weekly-goals']);
  });

  test("an ignored card is replaced by the next one, never piled up beside it", () => {
    const agreement = agreementOf(CARD_JOB);
    const nextMonday = new Date(MONDAY.getTime() + 7 * 86_400_000);
    postRoutineCard(agreement, MONDAY);
    expect(postRoutineCard(agreement, nextMonday)).toStartWith('changed:');
    const waiting = readProposalLedger().proposals.filter(({ responsibility, state }) => responsibility === 'weekly-goals' && state === 'waiting');
    expect(waiting.map(({ source }) => source)).toEqual(['routine:weekly-goals:2026-12-21']);
  });
});

describe("a pilot's review card", () => {
  const FIELDS: Fields = { title: 'Digest', owns: 'The digest is there', status: 'pilot', schedule: '0 19 * * *', 'done-when': 'x' };
  const digest = (fields: Fields = {}): Agreement => {
    const loaded = validate('digest', { ...FIELDS, ...fields }, 'Do it.', []);
    if (loaded.kind !== 'valid') {
      throw new Error(loaded.errors.join('; '));
    }
    return loaded.agreement;
  };
  const day = (count: number): Date => new Date(MONDAY.getTime() + count * 86_400_000);
  const trial: ResponsibilityState = { ...EMPTY_STATE, pilotSince: MONDAY.toISOString(), history: [{ at: MONDAY.toISOString(), outcome: 'changed', line: 'x' }] };
  const asked = (ledger: ProposalLedger) => ledger.proposals.filter(({ source }) => source.startsWith('trial:'));
  const cards = (count: number): ProposalLedger => {
    let next = 0;
    const card = (source: string) => ({ source, title: source, trigger: 't', quote: '', detail: 'd', reach: 'r', estimate: '5m', due: '', prompt: 'p' });
    return addProposals(EMPTY_LEDGER, Array.from({ length: count }, (_, i) => card(`task:aa-${100 + i}`)), MONDAY, 'digest', () => `p-${next++}`).ledger;
  };

  test('comes two weeks in, says how its runs went and how many of its cards were opened, and opens the review of that job', () => {
    const run = (outcome: 'changed' | 'error') => ({ at: MONDAY.toISOString(), outcome, line: 'x' });
    const state = { ...trial, history: [run('changed'), run('error'), run('changed')] };
    const opened = decide(cards(2), 'p-0', 'start', MONDAY);
    const deck = opened.outcome === 'decided' ? opened.ledger : EMPTY_LEDGER;
    expect(asked(askAboutTrial(deck, digest(), state, day(13)))).toEqual([]);
    const [review] = asked(askAboutTrial(deck, digest(), state, day(14)));
    expect(review).toMatchObject({
      responsibility: '',
      title: 'Keep, change or drop: Digest',
      trigger: 'Two weeks on trial: 3 runs on record, 1 failed; 1 of 2 cards opened'
    });
    expect(review?.prompt).toContain('About the digest responsibility: its trial is over.');
  });

  test('counts only this trial: runs and cards from before the job went back to pilot are left out', () => {
    const run = (count: number, outcome: 'quiet' | 'error') => ({ at: day(count).toISOString(), outcome, line: 'x' });
    const state = { ...trial, pilotSince: day(3).toISOString(), history: [run(5, 'quiet'), run(4, 'quiet'), run(2, 'error'), run(1, 'error')] };
    const [review] = asked(askAboutTrial(cards(2), digest(), state, day(17)));
    expect(review?.trigger).toBe('Two weeks on trial: 2 runs on record, 0 failed');
  });

  test('is asked once while the deck remembers it, ignored or answered, and past a full lane', () => {
    const first = askAboutTrial(cards(10), digest(), trial, day(14));
    expect(asked(first)).toHaveLength(1);
    expect(askAboutTrial(first, digest(), trial, day(15))).toBe(first);
    const ignored: ProposalLedger = { proposals: first.proposals.map((card) => ({ ...card, state: 'expired' })) };
    expect(askAboutTrial(ignored, digest(), trial, day(22))).toBe(ignored);
    expect(asked(askAboutTrial(EMPTY_LEDGER, digest(), trial, day(60))), 'forgotten, so asked again').toHaveLength(1);
  });

  test('never comes for a job that has not run in its trial, as one waiting on a job that is off', () => {
    expect(asked(askAboutTrial(EMPTY_LEDGER, digest(), { ...trial, history: [] }, day(20)))).toEqual([]);
    expect(asked(askAboutTrial(EMPTY_LEDGER, digest(), { ...trial, pilotSince: day(1).toISOString() }, day(20)))).toEqual([]);
  });

  test('never comes for a job off trial, or one with a review date or an end of its own', () => {
    const settled = [digest({ status: 'active', review: '2027-02-01' }), digest({ review: '2027-02-01' }), digest({ until: '2027-01-10' })];
    expect(settled.flatMap((agreement) => asked(askAboutTrial(EMPTY_LEDGER, agreement, trial, day(20))))).toEqual([]);
  });
});

describe('the shipped responsibilities', () => {
  test('every one loads valid, and only the heartbeat’s own jobs, the free checks and the job that does small work first ship switched on', () => {
    const shipped = loadAll({ home: resolve(FOLDERS.HOME, 'no-such-folder'), plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') });
    expect(shipped.filter((item) => item.kind === 'invalid').map((item) => item.name)).toEqual([]);
    const on = shipped.flatMap((item) => (item.kind === 'valid' && item.agreement.status !== 'proposed' ? [item.agreement.name] : []));
    expect(on.sort()).toEqual(['delegation', 'prep', 'scout', 'sync-due', 'tasks', 'updates']);
    const prep = shipped.find((item) => item.kind === 'valid' && item.agreement.name === 'prep');
    expect(prep?.kind === 'valid' && [prep.agreement.status, prep.agreement.shipsOn, prep.agreement.review], 'on for good, with no trial').toEqual(['active', true, undefined]);
  });
});
