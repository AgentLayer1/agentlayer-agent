import { FILES, FOLDERS } from '@/config';
import { cardTasks, taskIdOf } from '@/proposals/card-tasks';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals, type ProposalInput } from '@/proposals/rules';
import { EMPTY_BOOK } from '@/responsibilities/ledger';
import { localISO, shiftDate, todayDate } from '@/shared/date';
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

test("a task changed on the day its card expired is news, to the day's last second; a day later it isn't", () => {
  const input = { ...card('task:sw-001'), task: cardTasks(NOW)('task:sw-001') };
  const [waiting] = addProposals(EMPTY_LEDGER, [input], LONG_AGO).ledger.proposals;
  const addedAfter = (decidedAt: string): number =>
    addProposals(
      { proposals: waiting ? [{ ...waiting, state: 'expired', decidedAt }] : [] },
      [input],
      new Date(localISO('2026-01-04', '09:00'))
    ).added.length;
  const lastSecond = localISO('2026-01-02', '23:59').replace('23:59:00', '23:59:59');
  expect([addedAfter(lastSecond), addedAfter(localISO('2026-01-03', '00:01'))]).toEqual([1, 0]);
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
});
