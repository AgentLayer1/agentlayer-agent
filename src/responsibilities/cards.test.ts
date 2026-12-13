import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { readProposalLedger } from '@/proposals/ledger';
import { postRoutineCard, routineCard } from '@/responsibilities/cards';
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

describe('the shipped responsibilities', () => {
  test('every one loads valid, and only the heartbeat’s own jobs and the free checks ship switched on', () => {
    const shipped = loadAll({ home: resolve(FOLDERS.HOME, 'no-such-folder'), plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') });
    expect(shipped.filter((item) => item.kind === 'invalid').map((item) => item.name)).toEqual([]);
    const on = shipped.flatMap((item) => (item.kind === 'valid' && item.agreement.status !== 'proposed' ? [item.agreement.name] : []));
    expect(on.sort()).toEqual(['scout', 'sync-due', 'tasks', 'updates']);
  });
});
