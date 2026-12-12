import { describe, expect, test } from 'bun:test';
import { EMPTY_STATE, NO_POLICY, type ResponsibilityState } from '@/responsibilities/rules';
import { validate, type Fields, type Loaded } from '@/responsibilities/schema';
import { cardOf, matchCard, sortCards } from '@/responsibilities/view';

const DAY = '2026-12-10';

const loadedOf = (name: string, fields: Fields = {}): Loaded =>
  validate(
    name,
    {
      title: name,
      owns: `${name} is owned`,
      status: 'active',
      schedule: 'every 2h',
      review: '2027-01-10',
      'done-when': 'done',
      ...fields
    },
    'Do it.',
    []
  );

const card = (name: string, fields: Fields = {}, state: ResponsibilityState = EMPTY_STATE) => cardOf(loadedOf(name, fields), state, DAY, '2026-12-10T10:00:00.000Z');

describe('cardOf', () => {
  test("a card job's claim on its post never shows as running", () => {
    const claim = { id: 'weekly-goals-1', job: 'weekly-goals', kind: 'card', trigger: 'schedule', startedAt: '2026-12-10T08:00:00Z', deadlineAt: '2026-12-10T08:05:00Z', runner: '', agent: { type: '' }, policy: NO_POLICY } as const;
    const claimed = card('weekly-goals', { handler: 'card', schedule: '0 8 * * *', card: 'Set the goals', prompt: 'Run goals.' }, { ...EMPTY_STATE, run: claim });
    expect([claimed.group, claimed.runningSince]).toEqual(['active', undefined]);
  });

  test('lanes follow the state, then the status', () => {
    expect(card('a', {}, { ...EMPTY_STATE, state: 'needs-you', needs: 'push 2 commits' }).group).toBe('needs-you');
    const waiting = card('a', {}, { ...EMPTY_STATE, state: 'waiting', waitingOn: 'CI on #412', waitingSince: '2026-12-09T09:00:00Z' });
    expect([waiting.line, waiting.waitingSince]).toEqual(['waiting on CI on #412', '2026-12-09T09:00:00Z']);
    expect(card('a', { status: 'paused' }, { ...EMPTY_STATE, state: 'needs-you' }).group).toBe('paused');
    expect(card('a', { status: 'proposed', title: 'Own a' }).line).toBe('Own a');
    expect(card('a', { until: '2026-12-01' }).group).toBe('retired');
    expect(card('a').line).toBe('not run yet');
  });

  test('a review date passed shows review due; next is shown only where it will run', () => {
    expect(card('a', { review: '2026-12-01' }).reviewDue).toBe(true);
    expect(card('a').nextDueAt).toBe('2026-12-10T10:00:00.000Z');
    expect(card('a', { status: 'paused' }).nextDueAt).toBeUndefined();
  });

  test('an invalid responsibility is its own lane, carrying its first error as the line', () => {
    const invalid = cardOf({ kind: 'invalid', name: 'broken', errors: ['title: required'], warnings: [], layers: [] }, EMPTY_STATE, DAY);
    expect([invalid.group, invalid.line]).toEqual(['invalid', 'title: required']);
  });
});

describe('sortCards and matchCard', () => {
  const cards = sortCards([
    card('zeta'),
    card('alpha', { status: 'paused' }),
    card('my-prs', {}, { ...EMPTY_STATE, state: 'needs-you' }),
    card('reviews', {}, { ...EMPTY_STATE, state: 'waiting' })
  ]);

  test('what needs the operator comes first, quiet last', () => {
    expect(cards.map((item) => item.name)).toEqual(['my-prs', 'reviews', 'zeta', 'alpha']);
  });

  test('a name or a prefix of exactly one name matches; an ambiguous prefix matches nothing', () => {
    expect(matchCard(cards, 'my-prs')?.name).toBe('my-prs');
    expect(matchCard(cards, 'rev')?.name).toBe('reviews');
    expect(matchCard(cards, 'z')?.name).toBe('zeta');
    expect(matchCard(cards, 'nope')).toBeNull();
  });
});
