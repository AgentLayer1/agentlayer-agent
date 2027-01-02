import { FOLDERS } from '@/config';
import { endLive, writeLive } from '@/live/live';
import { answerById } from '@/messages/command';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals } from '@/proposals/rules';
import { looseEnds } from '@/responsibilities/checks/loose-ends';
import type { StartInput } from '@/sessions/launch';
import { ACTION_STATUS } from '@/shared/activity';
import { afterEach, expect, test } from 'bun:test';
import { deliver, type AnswerContext, type AskedLast } from './deliver';
import type { QuestionLeft } from './question-left';

const ID = '0a1b2c3d-0000-4000-8000-000000000001';
const LEFT: QuestionLeft = { question: 'Want me to delete it?', context: '', turn: 3, hasChoices: false };
const ANSWER = { asker: { session: ID, turn: 3 }, question: LEFT.question, answer: 'yes' };

const opened: StartInput[] = [];
const launcher = { isHere: () => true, start: (input: StartInput) => (opened.push(input), 'Opened in Rex.') };
const asked: AskedLast = (id) => (id === ID ? LEFT : undefined);
const context: AnswerContext = { home: FOLDERS.HOME, env: {}, now: new Date(), adapters: [launcher], asked };

afterEach(() => {
  opened.length = 0;
  endLive('claude', ID);
});

test('a closed session opens again on the answer, and with no launcher its line says it whole', () => {
  expect(deliver(ANSWER, context)).toEqual({ where: 'Opened in Rex.' });
  expect(opened[0]).toMatchObject({ resume: ID, prompt: `On your question "${LEFT.question}": yes` });
  expect(deliver({ ...ANSWER, answer: "it's `fine`" }, { ...context, adapters: [] })).toEqual({
    manual: expect.stringContaining(`--resume ${ID} -- 'On your question "${LEFT.question}": it'\\''s \`fine\`'`)
  });
});

test('an answer goes nowhere once the session has moved on, be it to the same words, or for a session not here', () => {
  const to = (more: object, last: AskedLast = asked) => deliver({ ...ANSWER, ...more }, { ...context, asked: last });
  expect(to({}, () => ({ ...LEFT, turn: 5 }))).toEqual({ movedOn: true });
  expect(to({ question: 'You may push now?' })).toEqual({ movedOn: true });
  expect(to({}, () => null)).toEqual({ movedOn: true });
  expect(to({ asker: { session: '../x; rm', turn: 3 } }, () => LEFT)).toMatchObject({ error: expect.stringContaining("isn't here") });
  expect(to({}, () => undefined)).toMatchObject({ error: expect.stringContaining("isn't here") });
  expect(opened).toEqual([]);
});

test('a session that may be open is never opened a second time, however long it has rested', () => {
  writeLive('claude', ID, 'idle', new Date(Date.now() - 60_000));
  expect(deliver(ANSWER, context)).toMatchObject({ error: expect.stringContaining('answer it there') });
  expect(opened).toEqual([]);
});

test('a press settles its card, and one that could not go brings the card back', () => {
  const turns = ['One.', 'Two.', LEFT.question].map((text) => ({ role: 'assistant' as const, text }));
  const session = { host: 'claude' as const, id: ID, file: '', title: 'x', cwd: '', branch: null, started: null, lastTimestamp: null, lastActive: Date.now() - 4 * 3_600_000, turns, resume: '' };
  const { ledger, added } = addProposals(EMPTY_LEDGER, looseEnds([session], null, new Date()), new Date());
  updateProposals(() => ({ next: ledger, result: undefined }));
  const press = () => answerById(added[0]?.id ?? '', { pick: 1 }, [launcher], asked);
  const state = () => readProposalLedger().proposals[0]?.state;
  writeLive('claude', ID, 'idle');
  expect([press().status, state()]).toEqual([ACTION_STATUS.failed, 'waiting']);
  endLive('claude', ID);
  expect([press(), state()]).toEqual([{ status: ACTION_STATUS.applied, line: 'Answered: Yes. Opened in Rex.' }, 'answered']);
  expect(opened[0]?.prompt).toBe(`On your question "${LEFT.question}": Yes`);
});
