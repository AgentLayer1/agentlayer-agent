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
      context: 'The branch is pushed.',
      turn: 1,
      hasChoices: false
    });
    expect(questionLeft(session(1, 'Found two.\n\nShould I fix both?', 4))).toMatchObject({ question: 'Should I fix both?', context: 'Found two.' });
  });

  test('is none when it closed on a statement, or the operator spoke last', () => {
    expect(questionLeft(session(1, 'Is it done? Yes, it is.', 4))).toBeNull();
    expect(questionLeft({ turns: [{ role: 'assistant', text: 'Go on?' }, { role: 'user', text: 'yes' }] })).toBeNull();
    expect(questionLeft({ turns: [{ role: 'assistant', text: 'Go on?' }, { role: 'assistant', text: 'quiet', background: true }] })?.question, 'a background run is no answer').toBe('Go on?');
  });

  test('is one in any language, and one its choices are listed under', () => {
    expect(questionLeft(session(1, 'تم. هل أدفع الفرع؟', 4))?.question).toBe('هل أدفع الفرع؟');
    expect(questionLeft(session(1, 'プッシュしました。削除しますか？', 4))?.question).toBe('削除しますか？');
    expect(questionLeft(session(1, 'Two ways.\n\nWhich do you want?\n\n1. Rebase it\n   on main\n2. Merge it', 4))).toMatchObject({ question: 'Which do you want?', hasChoices: true });
  });

  test('is found right under a heading or a code block', () => {
    expect(questionLeft(session(1, 'Done.\n\n## Next\nShould I push it?', 4))?.question).toBe('Should I push it?');
    expect(questionLeft(session(1, '```sh\ngit push\n```\nRun it?', 4))?.question).toBe('Run it?');
  });

  test.each([
    ['a list', 'Open points:\n\n- Is the key rotated?\n- Who owns the deploy?'],
    ['a list right under its line', 'Open points:\n- Who owns the deploy?'],
    ['a quote', 'The reviewer wrote:\n\n> Should this be cached?'],
    ['a table', '| a | b? |'],
    ['a table with open sides', 'Option | Proceed?'],
    ['a quote that runs on', '> The reviewer asked\nshould this be cached?'],
    ['a lettered list', 'Open points:\n\na) Ship it\nb) Should we tell them?'],
    ['code', 'The flag is `isReady?`'],
    ['an address', 'See https://example.com/?']
  ])('is none that only stands in %s', (_what, text) => {
    expect(questionLeft(session(1, text, 4))).toBeNull();
  });

  test('offers a yes only to what a yes answers, recommends nothing, and is another card when asked again', () => {
    const cardOf = (text: string, before: HostSession['turns'] = []) => looseEnds([session(1, '', 4, { turns: [...before, { role: 'assistant', text }] })], null, NOW)[0];
    const does = (text: string) => cardOf(text)?.question?.options.map((option) => option.does);
    expect([does('Want me to push it?'), does('Should I wait for the review?'), does('Proceed?')]).toEqual(Array(3).fill(['reply', 'note']));
    const facts = ['Which database?', 'Should I push it or wait?', 'Should I push now / later?', 'Shall I?\n\n- now\n- later', 'Can you share the log?', 'Do you have the key?', 'Is there anything else?'];
    expect(facts.map(does)).toEqual(facts.map(() => ['note']));
    expect(cardOf('Proceed?')?.question?.pick).toBeUndefined();
    expect(cardOf('Proceed?', [{ role: 'assistant', text: 'Proceed?' }, { role: 'user', text: 'yes' }])?.source).not.toBe(cardOf('Proceed?')?.source);
  });

  test('becomes a card once the session is left, for three days, never for the heartbeat’s own', () => {
    const cards = looseEnds([session(1, 'One?', 1), session(2, 'Two?', 30), session(3, 'Three?', 4), session(4, 'Four?', 80), session(5, 'Five?', 5)], `${ID}5`, NOW);
    expect(cards.map(({ title, question }) => [title, question?.asker?.session])).toEqual([['Three?', `${ID}3`], ['Two?', `${ID}2`]]);
  });
});

describe('a habit in the answers', () => {
  const at = (hoursAgo: number): string => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
  const answered = (number: number, more: Partial<Proposal> = {}): Proposal =>
    proposal(`p-${number}`, `Did ${number} come?`, {
      state: 'answered',
      responsibility: 'tasks',
      question: { options: [{ label: 'Yes', does: 'close' }, { label: 'No', does: 'note' }], pick: 1 },
      answer: { words: 'Yes', pick: 1, at: at(number) },
      ...more
    });
  const five = [1, 2, 3, 4, 5].map((number) => answered(number));

  test('is five times running that one job’s advice was taken, and offers a rule without writing one', () => {
    const [card, ...others] = habits({ proposals: five });
    expect(others).toEqual([]);
    expect(card?.source).toBe('delegation:tasks:close');
    expect(card?.question?.options.map(({ does }) => does)).toEqual(['session', 'note']);
    expect(card?.prompt).toContain('write it only after a yes');
    expect(card?.prompt).toContain('- "Did 1 come?" → chose "Yes"');
  });

  test('breaks on another answer or the operator’s own words, and never mixes jobs', () => {
    expect(habits({ proposals: five.slice(1) })).toEqual([]);
    expect(habits({ proposals: [...five.slice(1), answered(1, { answer: { words: 'No', pick: 2, at: at(1) } })] })).toEqual([]);
    expect(habits({ proposals: [...five.slice(1), answered(1, { answer: { words: 'half', at: at(1) } })] })).toEqual([]);
    expect(habits({ proposals: [...five.slice(1), answered(1, { responsibility: 'brain' })] })).toEqual([]);
  });

  test('counts an answer though its card asks again, and never one that opened a session, which no rule can grant', () => {
    const opens = (number: number) => answered(number, { state: 'started', question: { options: [{ label: 'Open', does: 'session' }, { label: 'No', does: 'note' }], pick: 1 } });
    expect(habits({ proposals: [1, 2, 3, 4, 5].map(opens) })).toEqual([]);
    expect(habits({ proposals: five.map((card) => ({ ...card, state: 'waiting' as const })) })).toHaveLength(1);
  });

  test('once decided on, waits for five new answers', () => {
    const decided = (hoursAgo: number, state: Proposal['state'] = 'answered') => proposal('p-rule', 'Should tasks stop asking?', { source: 'delegation:tasks:close', state, decidedAt: at(hoursAgo) });
    expect(habits({ proposals: [...five, decided(0)] })).toEqual([]);
    expect(habits({ proposals: [...five, decided(3.5)] })).toEqual([]);
    expect(habits({ proposals: [...five, decided(0, 'expired')] }), 'left to lapse').toEqual([]);
    expect(habits({ proposals: [...five, decided(6)] })).toHaveLength(1);
  });
});
