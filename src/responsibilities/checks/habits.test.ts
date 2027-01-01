import type { HostSession } from '@/hosts/sessions';
import type { Proposal } from '@/proposals/ledger';
import { describe, expect, test } from 'bun:test';
import { proposal } from '../../workstations/sidebar/fixture';
import { habits } from './delegation';
import { questionLeft } from '@/sessions/question-left';
import { looseEnds } from './loose-ends';

const NOW = new Date('2026-12-10T12:00:00Z');
const ID = '0a1b2c3d-0000-4000-8000-00000000000';
const session = (number: number, text: string, hoursAgo: number, more: Partial<HostSession> = {}): HostSession => ({
  host: 'claude',
  id: `${ID}${number}`,
  file: '',
  title: `Session ${number}`,
  cwd: '/home',
  branch: null,
  started: null,
  lastTimestamp: null,
  lastActive: NOW.getTime() - hoursAgo * 3_600_000,
  turns: [
    { role: 'user', text: 'do it' },
    { role: 'assistant', text }
  ],
  resume: '',
  ...more
});

describe('a question a session left', () => {
  test('is its last sentence, with what led to it', () => {
    expect(questionLeft(session(1, 'All green.\n\nThe branch is pushed. Want me to **delete** the worktree?', 4))).toEqual({
      question: 'Want me to delete the worktree?',
      context: 'The branch is pushed.'
    });
    expect(questionLeft(session(1, 'Found two.\n\nShould I fix both?', 4))).toEqual({ question: 'Should I fix both?', context: 'Found two.' });
  });

  test('is none when it closed on a statement, or the operator spoke last', () => {
    expect(questionLeft(session(1, 'Is it done? Yes, it is.', 4))).toBeNull();
    expect(questionLeft({ turns: [{ role: 'assistant', text: 'Go on?' }, { role: 'user', text: 'yes' }] })).toBeNull();
    expect(questionLeft({ turns: [{ role: 'assistant', text: 'Go on?' }, { role: 'assistant', text: 'quiet', background: true }] })?.question, 'a background run is no answer').toBe('Go on?');
  });

  test('becomes a card once the session is left, for three days, never for the heartbeat’s own', () => {
    const cards = looseEnds([session(1, 'One?', 1), session(2, 'Two?', 30), session(3, 'Three?', 4), session(4, 'Four?', 80), session(5, 'Five?', 5)], `${ID}5`, NOW);
    expect(cards.map(({ title, session: id }) => [title, id])).toEqual([['Three?', `${ID}3`], ['Two?', `${ID}2`]]);
    expect(cards[0]?.options?.map(({ does }) => does)).toEqual(['reply', 'note']);
  });
});

describe('a habit in the answers', () => {
  const answered = (number: number, more: Partial<Proposal> = {}): Proposal =>
    proposal(`p-${number}`, `Did ${number} come?`, {
      state: 'answered',
      responsibility: 'tasks',
      options: [{ label: 'Yes', does: 'close' }, { label: 'No', does: 'note' }],
      pick: 1,
      picked: 1,
      answer: 'Yes',
      decidedAt: new Date(NOW.getTime() - number * 3_600_000).toISOString(),
      ...more
    });
  const five = [1, 2, 3, 4, 5].map((number) => answered(number));

  test('is five times running that one job’s advice was taken, and offers a rule without writing one', () => {
    const [card, ...others] = habits({ proposals: five });
    expect(others).toEqual([]);
    expect(card?.source).toBe('delegation:tasks:close');
    expect(card?.options?.map(({ does }) => does)).toEqual(['session', 'note']);
    expect(card?.prompt).toContain('write it only after a yes');
    expect(card?.prompt).toContain('- Did 1 come? → Yes');
  });

  test('breaks on another answer or the operator’s own words, and never mixes jobs', () => {
    expect(habits({ proposals: five.slice(1) })).toEqual([]);
    expect(habits({ proposals: [...five.slice(1), answered(1, { picked: 2, answer: 'No' })] })).toEqual([]);
    expect(habits({ proposals: [...five.slice(1), answered(1, { picked: undefined, answer: 'half' })] })).toEqual([]);
    expect(habits({ proposals: [...five.slice(1), answered(1, { responsibility: 'brain' })] })).toEqual([]);
  });

  test('once decided on, waits for five new answers', () => {
    const decided = (hoursAgo: number) => proposal('p-rule', 'Should tasks stop asking?', { source: 'delegation:tasks:close', state: 'answered', decidedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString() });
    expect(habits({ proposals: [...five, decided(0)] })).toEqual([]);
    expect(habits({ proposals: [...five, decided(3.5)] })).toEqual([]);
    expect(habits({ proposals: [...five, decided(6)] })).toHaveLength(1);
  });
});
