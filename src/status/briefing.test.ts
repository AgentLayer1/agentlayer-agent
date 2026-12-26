import { FILES, FOLDERS, TIMEZONE } from '@/config';
import { updateProposals, type Proposal } from '@/proposals/ledger';
import type { WorkTask } from '@/work/model';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { briefDay, briefFacts, heardSince } from './briefing';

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

const LAST = { date: '2026-12-23', text: 'Pick `ac-101`, `hs2-001`, then `ac-102`; also ac-103, ac-104 and ac-105.' };

describe('what the operator already heard', () => {
  test('is a task the last brief named, unchanged since; one it never named is news', () => {
    expect(heardSince([taskOf('ac-101'), taskOf('hs2-001'), taskOf('ac-900')], LAST, '2026-12-24')).toEqual(['ac-101', 'hs2-001']);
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

test('a wrap reads the one before it, by the day each is about: one written just after midnight closes the day before', async () => {
  const reports = resolve(FOLDERS.REPORTS, 'responsibilities');
  const tasks = resolve(FOLDERS.PROJECTS, 'heard', 'tasks');
  const wrap = (stamp: string, id: string): void => writeFileSync(resolve(reports, `${stamp}-evening.md`), `Still open: ${id}\n`);
  const task = (id: string): void =>
    writeFileSync(
      resolve(tasks, `${id}-x.md`),
      `---\nschema: 1\nid: ${id}\ntitle: ${id}\ntype: task\nstatus: open\npriority: P2\nproject: heard\ncreated: 2026-01-01\nupdated: 2026-01-02\n---\n\n## Description\n\nx\n`
    );
  mkdirSync(reports, { recursive: true });
  mkdirSync(tasks, { recursive: true });
  try {
    writeFileSync(resolve(FOLDERS.PROJECTS, 'heard', 'README.md'), '# Heard\n');
    ['hd-001', 'hd-002', 'hd-003'].forEach(task);
    wrap('2026-12-13-1900', 'hd-001');
    wrap('2026-12-15-0003', 'hd-002');
    const heardAt = async (now: Date) => (await briefFacts('evening', now)).heard;
    expect(await heardAt(new Date(2026, 11, 15, 19, 0))).toEqual(['hd-002']);
    expect(await heardAt(new Date(2026, 11, 16, 0, 2)), 'two late wraps in a row').toEqual(['hd-002']);
    wrap('2026-12-15-1900', 'hd-003');
    expect(await heardAt(new Date(2026, 11, 16, 0, 2)), "that evening's own is not the one before it").toEqual(['hd-002']);
    expect(await heardAt(new Date(2026, 11, 16, 19, 0))).toEqual(['hd-003']);
  } finally {
    rmSync(resolve(FOLDERS.PROJECTS, 'heard'), { recursive: true, force: true });
    ['2026-12-13-1900', '2026-12-15-0003', '2026-12-15-1900'].forEach((stamp) => rmSync(resolve(reports, `${stamp}-evening.md`), { force: true }));
  }
});

describe('the facts of a home', () => {
  const finances = resolve(FOLDERS.PROJECTS, 'finances');
  afterEach(() => {
    rmSync(finances, { recursive: true, force: true });
    rmSync(FILES.PROPOSALS, { force: true });
  });

  test('names the day in the Umm al-Qura calendar too, and with no finances says nothing about tax', async () => {
    const facts = await briefFacts('morning', new Date('2026-02-18T09:00:00Z'));
    expect([facts.hijri, facts.tax, facts.taxProblem]).toEqual(['1 Ramadan 1447', null, undefined]);
  });

  test('carry the day itself for a morning, the coming one for a wrap even past midnight, and null with no calendar', async () => {
    const event = (title: string, day: string) => ({ title, day, calendar: 'Family' });
    const calendarFor = async (brief: 'morning' | 'evening', now: Date): Promise<string | null> => (await briefFacts(brief, now)).calendar;
    const [morning, evening, late] = [new Date(2026, 11, 24, 7, 0), new Date(2026, 11, 24, 21, 0), new Date(2026, 11, 25, 1, 0)];
    expect(await calendarFor('morning', morning)).toBeNull();
    mkdirSync(dirname(FILES.CALENDAR), { recursive: true });
    writeFileSync(
      FILES.CALENDAR,
      JSON.stringify({
        v: 1,
        updatedAt: morning.toISOString(),
        from: '2026-12-24',
        to: '2027-01-23',
        timeZone: TIMEZONE,
        pendingInvitations: 0,
        events: [event('Thursday thing', '2026-12-24'), event('Friday thing', '2026-12-25'), event('Saturday thing', '2026-12-26')]
      })
    );
    try {
      const named = async (brief: 'morning' | 'evening', now: Date) => (await calendarFor(brief, now))?.match(/\w+ thing/g);
      expect(await named('morning', morning)).toEqual(['Thursday thing']);
      expect(await named('evening', evening)).toEqual(['Friday thing']);
      expect(await named('evening', late), 'still the coming morning').toEqual(['Friday thing']);
      expect(await calendarFor('morning', new Date(2027, 2, 1, 7, 0)), 'a day the file never reached').toBeNull();
    } finally {
      rmSync(FILES.CALENDAR);
    }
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
