import { FILES, FOLDERS } from '@/config';
import { taskIdOf } from '@/messages/subject';
import { cardTasks } from '@/proposals/card-tasks';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals, type ProposalInput } from '@/proposals/rules';
import { EMPTY_BOOK } from '@/responsibilities/ledger';
import { shiftDate, todayDate } from '@/shared/date';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sweepCards } from './sweep';

const NOW = new Date();
const TODAY = todayDate(NOW);
const PROJECT = resolve(FOLDERS.PROJECTS, 'sweep-acme');
const LONG_AGO = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);

const card = (source: string): ProposalInput => ({
  source,
  title: source,
  trigger: 't',
  quote: '',
  detail: 'd',
  reach: 'r',
  estimate: '5m',
  due: '',
  prompt: 'p'
});

const task = (id: string, status: string, due: string): void =>
  writeFileSync(
    resolve(PROJECT, 'tasks', `${id}-x.md`),
    `---\nschema: 1\nid: ${id}\ntitle: ${id}\ntype: task\nstatus: ${status}\npriority: P1\nproject: sweep-acme\ncreated: 2026-01-01\nupdated: 2026-01-02\ndue: "${due}"\n---\n\n## Description\n\nx\n`
  );

beforeAll(() => {
  mkdirSync(resolve(PROJECT, 'tasks'), { recursive: true });
  writeFileSync(resolve(PROJECT, 'README.md'), '# Sweep\n');
  task('sw-001', 'open', '');
  task('sw-002', 'open', shiftDate(TODAY, 7));
  task('sw-003', 'open', shiftDate(TODAY, 8));
  task('sw-004', 'open', shiftDate(TODAY, -3));
  task('sw-005', 'done', '');
});
afterAll(() => {
  rmSync(PROJECT, { recursive: true, force: true });
  rmSync(FILES.PROPOSALS, { force: true });
});

test('the sweep reads each card\'s task from its file: due within a week or overdue stays, closed retires, the rest expire', () => {
  const sources = ['task:sw-001', 'task:sw-002', 'task:sw-003', 'task:sw-004', 'task:sw-005', 'tidy:task:sw-005'];
  updateProposals(() => ({ next: addProposals(EMPTY_LEDGER, sources.map(card), LONG_AGO).ledger, result: undefined }));
  sweepCards([], EMPTY_BOOK, NOW);
  expect(readProposalLedger().proposals.map(({ source, state }) => [source, state])).toEqual([
    ['task:sw-001', 'expired'],
    ['task:sw-002', 'waiting'],
    ['task:sw-003', 'expired'],
    ['task:sw-004', 'waiting'],
    ['task:sw-005', 'retired'],
    ['tidy:task:sw-005', 'retired']
  ]);
});

test('a card under a key of the job\'s own goes with its task: closed retires it, due soon keeps it', () => {
  updateProposals(() => ({
    next: addProposals(EMPTY_LEDGER, ['tasks:sw-005-last-step', 'tasks:sw-002-first-step', 'tasks:sw-001-whenever'].map(card), LONG_AGO).ledger,
    result: undefined
  }));
  sweepCards([], EMPTY_BOOK, NOW);
  expect(readProposalLedger().proposals.map(({ state }) => state)).toEqual(['retired', 'waiting', 'expired']);
});

test("a task whose date doesn't read stops neither the sweep nor the cards beside it", () => {
  const file = resolve(PROJECT, 'tasks', 'sw-001-x.md');
  const text = readFileSync(file, 'utf-8');
  writeFileSync(file, text.replace('updated: 2026-01-02', 'updated: unknown'));
  try {
    updateProposals(() => ({ next: addProposals(EMPTY_LEDGER, ['task:sw-001', 'sync'].map(card), LONG_AGO).ledger, result: undefined }));
    sweepCards([], EMPTY_BOOK, NOW);
    expect(readProposalLedger().proposals.map(({ state }) => state)).toEqual(['expired', 'expired']);
  } finally {
    writeFileSync(file, text);
  }
});

test('each source reads the task behind it: whether it presses, when it changed, and nothing for a source that names none', () => {
  const taskOf = cardTasks(NOW);
  expect(taskOf('task:sw-002')?.isPressing).toBe(true);
  expect(taskOf('task:sw-001')).toMatchObject({ isPressing: false, updated: '2026-01-02' });
  expect([taskOf('sync'), taskOf('gh:acme/app#7'), taskOf('task:zz-999')]).toEqual([undefined, undefined, undefined]);
  expect([taskIdOf('task:hs2-001'), taskIdOf('tidy:task:sw-005')], 'a prefix a collision numbered is one too').toEqual(['hs2-001', 'sw-005']);
  expect(['task:sw-001:send', 'tasks:sw-001-late-reports', 'TASKS:SW-001'].map(taskIdOf)).toEqual(['sw-001', 'sw-001', 'sw-001']);
  const none = ['task:backlog', 'review:acme/app#112@abc1234:', 'sync:next:finish-1059', 'tasks:reply-to-ada-012', 'tasks:sw-001x', 'sw-001'];
  expect(none.map(taskIdOf)).toEqual(none.map(() => ''));
});
