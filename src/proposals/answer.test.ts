import { FILES, FOLDERS } from '@/config';
import { answerById, runMessagesCommand } from '@/messages/command';
import { ACTION_STATUS } from '@/shared/activity';
import { findTaskById } from '@/tasks/scan';
import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { proposalMessages } from './kind';
import { EMPTY_LEDGER, parseLedger, readProposalLedger, updateProposals } from './ledger';
import type { AnswerOption } from './question';
import { addProposals, answerLines, proposalCards, type ProposalInput } from './rules';
import { tools } from './tool';

const PROJECT = resolve(FOLDERS.PROJECTS, 'answer-acme');
const TASK = resolve(PROJECT, 'tasks', 'az-001-confirm-the-delivery.md');
const OPTIONS: AnswerOption[] = [
  { label: 'Yes, it came', does: 'close' },
  { label: 'I asked again', does: 'again', on: '2099-01-05' },
  { label: "No, I'll chase it", does: 'note' }
];

const question = (fields: Partial<ProposalInput> = {}): ProposalInput => ({
  source: 'task:az-001',
  title: 'Did Ada confirm the delivery?',
  trigger: 'It was due on Friday',
  quote: '',
  detail: 'No reply is on record.',
  reach: 'Notes your answer on the task.',
  estimate: '1m',
  due: '',
  prompt: '',
  options: OPTIONS,
  pick: 1,
  ...fields
});

const post = (input: ProposalInput = question()): string => {
  const { ledger, added } = addProposals(EMPTY_LEDGER, [input], new Date());
  updateProposals(() => ({ next: ledger, result: undefined }));
  return added[0]?.id ?? '';
};
const card = () => readProposalLedger().proposals[0];
const taskText = (): string => readFileSync(TASK, 'utf-8');

beforeEach(() => {
  rmSync(FILES.PROPOSALS, { force: true });
  mkdirSync(resolve(PROJECT, 'tasks'), { recursive: true });
  writeFileSync(resolve(PROJECT, 'README.md'), '# Answer Acme\n');
  writeFileSync(
    TASK,
    '---\nid: az-001\ntitle: Confirm the delivery\ntype: task\nstatus: open\npriority: P1\nproject: answer-acme\nassignee: [user]\nlabels: []\ncreated: 2026-11-01\nupdated: 2026-11-01\ndepends_on: []\n---\n\n## Description\n\nx\n\n## Checklist\n\n## Thread\n'
  );
});
afterAll(() => {
  rmSync(PROJECT, { recursive: true, force: true });
  rmSync(FILES.PROPOSALS, { force: true });
});

describe('answering a card', () => {
  test('a closing answer is noted on the task with its question, and closes it', () => {
    const id = post();
    expect(answerById(id, { pick: 1 }, [])).toEqual({ status: ACTION_STATUS.applied, line: 'Answered: Yes, it came. az-001 is closed.' });
    expect([card()?.state, card()?.answer, card()?.picked]).toEqual(['answered', 'Yes, it came', 1]);
    expect(findTaskById('az-001')?.frontmatter.status).toBe('done');
    expect(taskText()).toContain('Answered from the inbox. Did Ada confirm the delivery? → Yes, it came');
  });

  test("the operator's own words are kept, and close nothing", () => {
    const id = post();
    expect(answerById(id, { text: '  half of it came  ' }, []).line).toBe('Answered: half of it came. Noted on az-001.');
    expect([card()?.answer, card()?.picked]).toEqual(['half of it came', undefined]);
    expect(findTaskById('az-001')?.frontmatter.status).toBe('open');
  });

  test('asking again keeps the answer and puts the card off until that morning', () => {
    const id = post();
    expect(answerById(id, { pick: 2 }, []).line).toContain('It asks again on the day.');
    expect(card()?.state).toBe('waiting');
    expect(card()?.laterUntil).toStartWith('2099-01-05T08:00:00');
    expect(taskText()).toContain('→ I asked again');
  });

  test('a second press changes nothing, and an answer it never offered is refused', () => {
    const id = post();
    expect(answerById(id, { pick: 4 }, []).status).toBe(ACTION_STATUS.failed);
    answerById(id, { pick: 3 }, []);
    const after = taskText();
    expect(answerById(id, { pick: 1 }, []).status).toBe(ACTION_STATUS.unchanged);
    expect(taskText()).toBe(after);
    expect(findTaskById('az-001')?.frontmatter.status).toBe('open');
  });

  test("an answer that can't be carried out puts the card back unanswered", () => {
    const id = post();
    rmSync(TASK);
    expect(answerById(id, { pick: 1 }, [])).toMatchObject({ status: ACTION_STATUS.failed });
    expect([card()?.state, card()?.answer]).toEqual(['waiting', undefined]);
  });

  test('a session option opens the session, told the question and the answer', () => {
    const prompts: string[] = [];
    const launcher = { isHere: () => true, start: ({ prompt }: { prompt: string }) => (prompts.push(prompt), 'Opened.') };
    const id = post(question({ prompt: 'Work on az-001.', options: [{ label: 'Draft a chaser', does: 'session' }, { label: 'Leave it', does: 'note' }] }));
    answerById(id, { pick: 1 }, [launcher]);
    expect(card()?.state).toBe('started');
    expect(prompts[0]).toContain('Did Ada confirm the delivery? Draft a chaser');
    expect(prompts[0]).toContain('Work on az-001.');
  });

  test('the CLI takes a number or words, and a card that asks nothing says so', () => {
    const said = spyOn(console, 'log').mockImplementation(() => {});
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(runMessagesCommand('answer', [post(), '3'])).toBe(0);
      expect(runMessagesCommand('answer', [post(), '--text=next week'])).toBe(0);
      expect(card()?.answer).toBe('next week');
      expect(runMessagesCommand('answer', [post(question({ options: undefined, pick: undefined, prompt: 'p' })), '1'])).toBe(1);
      expect(String(failed.mock.calls[0]?.[0])).toContain('asks nothing');
    } finally {
      said.mockRestore();
      failed.mockRestore();
    }
  });
});

test('a surface gets each label with what the code does for it, and the answers feed the next brief', () => {
  const id = post();
  expect(proposalCards(readProposalLedger())[0]).toMatchObject({
    pick: 1,
    options: [
      { label: 'Yes, it came', does: 'Notes it and closes the task' },
      { label: 'I asked again', does: 'Notes it on the task, asks again Mon 5 Jan' },
      { label: "No, I'll chase it", does: 'Notes it on the task' }
    ]
  });
  answerById(id, { pick: 3 }, []);
  expect(answerLines(readProposalLedger(), new Date())[0]).toEndWith("Did Ada confirm the delivery? → No, I'll chase it (task:az-001)");
  expect(answerLines(readProposalLedger(), new Date(Date.now() + 4 * 86_400_000))).toEqual([]);
});

test('an option that no longer reads drops the question, never half of it', () => {
  const [entry] = addProposals(EMPTY_LEDGER, [question()], new Date()).ledger.proposals;
  const read = parseLedger({ proposals: [{ ...entry, options: [OPTIONS[0], { label: 'x', does: 'pay' }] }] });
  expect(read.proposals[0]?.options).toBeUndefined();
});

test('a question started from a surface with no answers still has something to say', () => {
  const { added } = addProposals(EMPTY_LEDGER, [question()], new Date());
  const [item] = added;
  expect(item && proposalMessages.prompt(item)).toContain('This card asks: Did Ada confirm the delivery?');
});

describe('proposal_add with a question', () => {
  const refusalOf = async (fields: object, responsibility = 'tasks'): Promise<string | undefined> => {
    rmSync(FILES.PROPOSALS, { force: true });
    const { options: _options, pick: _pick, ...base } = question();
    const [tool] = tools;
    const answer = (await tool?.handler({
      responsibility,
      proposals: [{ close_task: false, draft: '', folder: '', ...base, question: { options: OPTIONS, pick: 1 }, ...fields }],
      retire: []
    })) as { added: unknown[]; refused: { reason: string }[] };
    return answer.added.length ? undefined : answer.refused[0]?.reason;
  };

  test('takes a question that stands on its own, with no prompt', async () => {
    expect(await refusalOf({})).toBeUndefined();
    expect(card()?.options).toHaveLength(3);
  });

  test.each([
    ['a title that asks nothing', { title: 'Confirm the delivery' }, 'question mark'],
    ['a pick that is no option', { question: { options: OPTIONS, pick: 4 } }, 'pick'],
    ['a day already past', { question: { options: [OPTIONS[0], { label: 'x', does: 'again', on: '2026-01-01' }], pick: 1 } }, 'after today'],
    ['closing with no task', { source: 'sync:x' }, 'open task'],
    ['a session with no prompt', { question: { options: [OPTIONS[0], { label: 'x', does: 'session' }], pick: 1 } }, 'prompt'],
    ['a question beside the one-tap close', { close_task: true }, 'close option']
  ])('refuses %s', async (_what, fields, reason) => {
    expect(await refusalOf(fields)).toContain(reason);
  });

  test("sends back a run's card that hides its question in the session, never a person's own", async () => {
    const hidden = { question: undefined, prompt: 'Open the draft. First ask me whether she has already confirmed.' };
    expect(await refusalOf(hidden)).toContain('ask that on the card');
    expect(await refusalOf(hidden, '')).toBeUndefined();
    expect(await refusalOf({ question: undefined, prompt: 'Draft it, and ask me before you change the task.' })).toBeUndefined();
  });
});
