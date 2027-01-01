import { FOLDERS } from '@/config';
import { endLive, writeLive } from '@/live/live';
import { answerById } from '@/messages/command';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals } from '@/proposals/rules';
import { looseEnds } from '@/responsibilities/checks/loose-ends';
import type { StartInput } from '@/sessions/launch';
import { ACTION_STATUS } from '@/shared/activity';
import { secretsReadBlocked } from '@/shared/sandbox-probe';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { deliver, type AnswerContext, type AskedLast } from './deliver';
import type { QuestionLeft } from './question-left';

const ID = '0a1b2c3d-0000-4000-8000-000000000001';
const LEFT: QuestionLeft = { question: 'Want me to delete it?', context: '', turn: 3, hasChoices: false };
const ANSWER = { asker: { session: ID, turn: 3 }, question: LEFT.question, answer: 'yes' };
const TEXT = `On your question "${LEFT.question}": yes`;
const NOW_OR_NEVER = { pickUpMs: 0, saidMs: 0 };

const opened: StartInput[] = [];
const launcher = { isHere: () => true, start: (input: StartInput) => (opened.push(input), 'Opened in Rex.') };
const asked: AskedLast = (id) => (id === ID ? LEFT : undefined);
const context: AnswerContext = { home: FOLDERS.HOME, env: {}, now: new Date(), adapters: [launcher], asked };
const left = (): string[] => (existsSync(FOLDERS.ANSWERS) ? readdirSync(FOLDERS.ANSWERS) : []);

// The session's side in a process of its own, since this one blocks while it waits: what mods/live/answers.ts does.
const receiver = (says: 'taken' | 'refused' | 'nothing') => {
  const file = resolve(FOLDERS.ANSWERS, `${ID}.json`);
  const script = `
    const fs = require('node:fs');
    while (!fs.existsSync(${JSON.stringify(file)})) { await Bun.sleep(20); }
    await Bun.sleep(50);
    const { press, text } = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf-8'));
    fs.rmSync(${JSON.stringify(file)});
    console.log(text);
    if (${says !== 'nothing'}) { fs.writeFileSync(${JSON.stringify(file.replace('.json', '.said.json'))}, JSON.stringify({ press, taken: ${says === 'taken'} })); }`;
  return Bun.spawn([process.execPath, '--no-env-file', '-e', script], { stdout: 'pipe' });
};

afterEach(() => {
  opened.length = 0;
  endLive('claude', ID);
  rmSync(FOLDERS.ANSWERS, { recursive: true, force: true });
});

test('an answer goes nowhere once the session has moved on, be it to the same words, or for a session not here', () => {
  const to = (more: object, last: AskedLast = asked) => deliver({ ...ANSWER, ...more }, { ...context, asked: last }, NOW_OR_NEVER);
  expect(to({}, () => ({ ...LEFT, turn: 5 }))).toEqual({ movedOn: true });
  expect(to({ question: 'You may push now?' })).toEqual({ movedOn: true });
  expect(to({}, () => null)).toEqual({ movedOn: true });
  expect(to({ asker: { session: '../x; rm', turn: 3 } }, () => LEFT)).toMatchObject({ error: expect.stringContaining('isn\'t here') });
  expect(to({}, () => undefined)).toMatchObject({ error: expect.stringContaining('isn\'t here') });
  expect([opened, left()]).toEqual([[], []]);
});

// Where answers wait is closed to an agent's shell, this suite's included when one runs it.
describe.skipIf(secretsReadBlocked())('an answer to the question a session still asks', () => {
  test('opens a closed one again on it, and leaves no file behind', () => {
    expect(deliver(ANSWER, context, NOW_OR_NEVER)).toEqual({ where: 'Opened in Rex.' });
    expect(opened[0]).toMatchObject({ resume: ID, prompt: TEXT });
    expect(left()).toEqual([]);
  });

  test('goes to an open one in the very words, and opens nothing once it says so', async () => {
    const session = receiver('taken');
    expect(deliver(ANSWER, context, { pickUpMs: 5_000, saidMs: 0 })).toEqual({ where: 'Sent to the open session.' });
    expect((await new Response(session.stdout).text()).trim()).toBe(TEXT);
    expect([opened, left()]).toEqual([[], []]);
  });

  test('is not sent when the open one refuses it', async () => {
    const session = receiver('refused');
    expect(deliver(ANSWER, context, { pickUpMs: 5_000, saidMs: 0 })).toMatchObject({ error: expect.stringContaining('didn\'t take it') });
    await session.exited;
    expect(opened).toEqual([]);
  });

  test('is never sent twice: one that took it and went silent is left with it', async () => {
    const session = receiver('nothing');
    expect(deliver(ANSWER, context, { pickUpMs: 1_500, saidMs: 200 })).toMatchObject({ where: expect.stringContaining('look there') });
    await session.exited;
    expect(opened).toEqual([]);
  });

  test('never opens a second program on a conversation that looks open, nor interrupts one at work', () => {
    writeLive('claude', ID, 'idle');
    expect(deliver(ANSWER, context, NOW_OR_NEVER)).toMatchObject({ error: expect.stringContaining('looks open') });
    writeLive('claude', ID, 'working');
    expect(deliver(ANSWER, context, NOW_OR_NEVER)).toMatchObject({ error: expect.stringContaining('busy') });
    expect([opened, left()]).toEqual([[], []]);
  });

  test('settles the card it was pressed on, and one that could not go brings the card back', async () => {
    const turns = [{ role: 'assistant' as const, text: 'One.' }, { role: 'assistant' as const, text: 'Two.' }, { role: 'assistant' as const, text: LEFT.question }];
    const session = { host: 'claude' as const, id: ID, file: '', title: 'x', cwd: '', branch: null, started: null, lastTimestamp: null, lastActive: Date.now() - 4 * 3_600_000, turns, resume: '' };
    const { ledger, added } = addProposals(EMPTY_LEDGER, looseEnds([session], null, new Date()), new Date());
    updateProposals(() => ({ next: ledger, result: undefined }));
    const press = () => answerById(added[0]?.id ?? '', { pick: 1 }, [launcher], asked);
    const state = () => readProposalLedger().proposals[0]?.state;
    writeLive('claude', ID, 'working');
    expect([press().status, state()]).toEqual([ACTION_STATUS.failed, 'waiting']);
    endLive('claude', ID);
    const open = receiver('taken');
    expect([press(), state()]).toEqual([{ status: ACTION_STATUS.applied, line: 'Answered: Yes, go ahead. Sent to the open session.' }, 'answered']);
    await open.exited;
  });
});
