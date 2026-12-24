import { FILES, FOLDERS } from '@/config';
import { updateProposals, type Proposal } from '@/proposals/ledger';
import type { WorkTask } from '@/work/model';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { briefDay, briefFacts, heardSince, hijriOf } from './briefing';

const taskOf = (id: string, fields: Partial<WorkTask> = {}): WorkTask => ({
  id,
  title: id,
  project: 'acme',
  status: 'open',
  priority: 'P1',
  due: '',
  horizon: '',
  updated: '2026-12-10',
  closed: '',
  assignee: [],
  dependsOn: [],
  blockedBy: '',
  issue: '',
  comments: 0,
  archived: false,
  path: `projects/acme/tasks/${id}.md`,
  ...fields
});

const LAST = { date: '2026-12-23', text: 'Pick `ac-101`, then `ac-102`; also ac-103, ac-104 and ac-105.' };

describe('what the operator already heard', () => {
  test('is a task the last brief named, unchanged since; one it never named is news', () => {
    expect(heardSince([taskOf('ac-101'), taskOf('ac-900')], LAST, '2026-12-24')).toEqual(['ac-101']);
    expect(heardSince([taskOf('ac-101', { updated: '' })], LAST, '2026-12-24'), 'nobody knows when it changed').toEqual([]);
  });

  test('comes back once it changed, is due in two days or overdue, blocks another, and drops out when closed', () => {
    const tasks = [
      taskOf('ac-101', { updated: '2026-12-23' }),
      taskOf('ac-102', { due: '2026-12-26' }),
      taskOf('ac-103', { due: '2026-12-01' }),
      taskOf('ac-104'),
      taskOf('ac-105', { status: 'done' }),
      taskOf('ac-901', { dependsOn: ['ac-104'] })
    ];
    expect(heardSince(tasks, LAST, '2026-12-24')).toEqual([]);
    expect(heardSince([taskOf('ac-102', { due: '2026-12-27' })], LAST, '2026-12-24')).toEqual(['ac-102']);
  });
});

test('a wrap written before 3am is about the day before; a morning brief never is', () => {
  const late = new Date(2026, 11, 24, 0, 2);
  const evening = new Date(2026, 11, 24, 19, 0);
  expect([briefDay('evening', late), briefDay('morning', late), briefDay('evening', evening)]).toEqual([
    '2026-12-23',
    '2026-12-24',
    '2026-12-24'
  ]);
});

test('the Hijri date reads in the Umm al-Qura calendar', () => {
  expect(hijriOf('2026-02-18')).toBe('1 Ramadan 1447');
});

describe('the facts of a home', () => {
  const finances = resolve(FOLDERS.PROJECTS, 'finances');
  afterEach(() => {
    rmSync(finances, { recursive: true, force: true });
    rmSync(FILES.PROPOSALS, { force: true });
  });

  test('with no finances it says nothing about tax', async () => {
    const facts = await briefFacts('morning', new Date());
    expect([facts.tax, facts.taxProblem]).toEqual([null, undefined]);
  });

  test('odd entries among the reports cost nothing', async () => {
    const briefs = resolve(FOLDERS.REPORTS, 'briefings');
    mkdirSync(resolve(briefs, '2026-01-05-0700-morning.md'), { recursive: true });
    symlinkSync(resolve(briefs, 'gone.md'), resolve(briefs, '2026-01-06-0700-morning.md'));
    expect((await briefFacts('morning', new Date())).heard).toEqual([]);
    rmSync(briefs, { recursive: true, force: true });
    writeFileSync(briefs, 'a file where the folder goes');
    expect((await briefFacts('morning', new Date())).heard).toEqual([]);
    rmSync(briefs, { force: true });
  });

  test("finances that can't be read cost the tax line alone, with the reason", async () => {
    mkdirSync(resolve(finances, 'entities'), { recursive: true });
    writeFileSync(resolve(finances, 'entities', 'acme.md'), '---\nname: [unclosed\n---\n');
    const facts = await briefFacts('morning', new Date());
    expect(facts.tax).toBeNull();
    expect(facts.taxProblem).toMatch(/error/i);
    expect(facts.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('the cards that expired in the last day are named; an older one is not', async () => {
    const now = new Date();
    const card = (id: string, title: string, hoursAgo: number): Proposal => ({
      id,
      source: `sync:${id}`,
      responsibility: '',
      title,
      trigger: 't',
      quote: '',
      detail: 'd',
      reach: 'r',
      estimate: '5m',
      due: '',
      prompt: 'p',
      folder: '',
      createdAt: now.toISOString(),
      state: 'expired',
      laterUntil: '',
      decidedAt: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString()
    });
    updateProposals(() => ({
      next: { proposals: [card('p-1', 'Sort the backlog', 2), card('p-2', 'Tidy the notes', 30)] },
      result: undefined
    }));
    expect((await briefFacts('evening', now)).expired).toEqual(['Sort the backlog']);
  });
});
