import { FILES, FOLDERS } from '@/config';
import { cardTasks } from '@/proposals/card-tasks';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals, type ProposalInput } from '@/proposals/rules';
import { shiftDate, todayDate } from '@/shared/date';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
  sweepCards(new Map(), NOW);
  expect(readProposalLedger().proposals.map(({ source, state }) => [source, state])).toEqual([
    ['task:sw-001', 'expired'],
    ['task:sw-002', 'waiting'],
    ['task:sw-003', 'expired'],
    ['task:sw-004', 'waiting'],
    ['task:sw-005', 'retired'],
    ['tidy:task:sw-005', 'retired']
  ]);
});

test('a task that has come to press counts as changed now, so its expired card may return; a source naming no task says nothing', () => {
  const taskOf = cardTasks(NOW);
  expect(Date.parse(taskOf('task:sw-002')?.changedAt ?? '')).toBeGreaterThan(NOW.getTime() - 1000);
  expect(taskOf('task:sw-001')?.changedAt).toStartWith('2026-01-02T00:00');
  expect([taskOf('sync'), taskOf('gh:acme/app#7'), taskOf('task:zz-999')]).toEqual([undefined, undefined, undefined]);
});
