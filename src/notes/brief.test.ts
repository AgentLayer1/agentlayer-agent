import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { FILES } from '@/config';
import { homeBrief, parsePublic, scoutBrief } from './brief';
import { runNotesCommand } from './command';
import { EMPTY_NOTES, readNotes as readNotesForTest, updateNotes, type Note, type NoteLedger } from './ledger';
import { HOME_LENSES, WEB_LENSES } from './lenses';
import { pickLens } from './rules';

const NOW = new Date('2026-11-22T10:00:00+08:00');

const writeNotes = (ledger: NoteLedger): void => updateNotes(() => ({ next: ledger, result: undefined }));

const PUBLIC = [
  '---',
  'title: Public',
  '---',
  '## Names',
  '- Acme Widgets',
  '- Call Ada on +60 12-345 6789',
  '## Sites',
  '- https://acme.example',
  '- http://acme.example',
  '- https://acme.example/search?q=1',
  '- https://apps.example/app/id1234567',
  '- https://user:pw@acme.example',
  '## Facts',
  '- Acme Widgets 2.0 is the current release',
  '- Acme Widgets runs on phones and the web',
  '- Registration No. 202601021416',
  '- Write to ada@acme.example',
  '- Our key is pplx-abcdefghijklmnopqrstuvwx',
  '## Place',
  '- Springfield 63000',
  '- Springfield, Freedonia',
  '## Unknown',
  '- dropped quietly'
].join('\n');

const note = (overrides: Partial<Note>): Note => ({
  id: 'n-1',
  at: '2026-11-21T09:00:00+08:00',
  source: 'site:acme',
  lens: 'public-drift',
  title: 'A finding',
  body: 'Body.',
  sources: ['https://acme.example'],
  next: 'Fix it.',
  state: 'waiting',
  decidedAt: '',
  laterUntil: '',
  folder: '',
  ...overrides
});

afterEach(() => {
  rmSync(FILES.PUBLIC, { force: true });
  writeNotes(EMPTY_NOTES);
});

test('the public file keeps only what may leave the machine: no email, long number, phone, or non-https or query link', () => {
  const { facts, refused } = parsePublic(PUBLIC);
  expect(facts).toEqual({
    names: ['Acme Widgets'],
    sites: ['https://acme.example', 'https://apps.example/app/id1234567'],
    facts: ['Acme Widgets runs on phones and the web'],
    topics: [],
    place: ['Springfield, Freedonia']
  });
  expect(refused.map(({ line }) => line)).toEqual([
    'Call Ada on +60 12-345 6789',
    'http://acme.example',
    'https://acme.example/search?q=1',
    'https://user:pw@acme.example',
    'Acme Widgets 2.0 is the current release',
    'Registration No. 202601021416',
    'Write to ada@acme.example',
    'Our key is pplx-abcdefghijklmnopqrstuvwx',
    'Springfield 63000'
  ]);
});

test('the lens is the one quietest longest, past one whose notes were mostly dismissed', () => {
  const record = {
    brain: { lastAt: '2026-11-20T09:00:00+08:00', notes: 1, started: 1, dismissed: 0, ignored: 0 },
    waiting: { lastAt: '2026-11-10T09:00:00+08:00', notes: 3, started: 0, dismissed: 3, ignored: 0 },
    signals: { lastAt: '2026-11-15T09:00:00+08:00', notes: 2, started: 1, dismissed: 1, ignored: 0 }
  };
  expect(pickLens(record, ['brain', 'waiting', 'signals'])).toBe('signals');
  expect(pickLens(record, ['brain', 'waiting', 'signals', 'opportunities'])).toBe('opportunities');
  expect(pickLens({ waiting: record.waiting }, ['waiting'])).toBe('waiting');
  const tie = { lastAt: '2026-11-15T09:00:00+08:00', notes: 2, started: 0, dismissed: 0, ignored: 0 };
  expect(pickLens({ brain: tie, signals: { ...tie, started: 2 } }, ['brain', 'signals'])).toBe('signals');
});

test("the scout's brief carries the public facts and nothing from the ledger but the day's room", () => {
  const [lens] = WEB_LENSES;
  const ledger: NoteLedger = {
    notes: [
      note({}),
      note({ id: 'n-2', source: 'task:aa-001', lens: 'brain', title: 'Ada owes a reply' }),
      note({ id: 'n-3', source: 'event:old', at: '2026-09-01T09:00:00+08:00', state: 'dismissed' })
    ]
  };
  const text = scoutBrief(parsePublic(PUBLIC).facts, lens, ledger, NOW);
  expect(text).toContain('Lens: public-drift.');
  expect(text).toContain('Month: November 2026');
  expect(text).toContain('- https://acme.example');
  expect(text).toContain('Room: at most 3 notes today.');
  expect(text).not.toContain('site:acme');
  expect(text).not.toContain('task:aa-001');
  expect(text).not.toContain('Ada');
  expect(text).not.toContain(FILES.PUBLIC);
});

const briefJson = (): unknown => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  const warned = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(runNotesCommand('brief', ['--json'])).toBe(0);
    return JSON.parse(String(said.mock.calls[0]?.[0] ?? ''));
  } finally {
    said.mockRestore();
    warned.mockRestore();
  }
};

test('each brief hands out the lens run least recently, so one that finds nothing still yields its turn', () => {
  expect(briefJson()).toMatchObject({
    lens: 'brain',
    agent: 'home-lens',
    prompt: expect.stringContaining('Lens: brain.')
  });
  expect(briefJson()).toMatchObject({ lens: 'waiting', agent: 'home-lens' });
  expect(briefJson(), 'with no public file, only home lenses').toMatchObject({ lens: 'brain', agent: 'home-lens' });
});

test("a home brief carries the day, the room and what is taken, but never the scout's facts", () => {
  writeNotes({ notes: [note({ lens: 'brain', source: 'task:aa-001', title: 'Ada owes a reply' })] });
  const [brain] = HOME_LENSES;
  const text = homeBrief(brain, readNotesForTest(), NOW, '');
  expect(text).toContain('Lens: brain.');
  expect(text).toContain('Today: 2026-11-22');
  expect(text).toContain('- task:aa-001 (Ada owes a reply)');
  expect(text).not.toContain("operator's own rules");
});

test('notes public reports what the code keeps and leaves out, and hands out no run', () => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  const warned = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(runNotesCommand('public', []), 'no public file yet').toBe(1);
    mkdirSync(dirname(FILES.PUBLIC), { recursive: true });
    writeFileSync(FILES.PUBLIC, PUBLIC);
    expect(runNotesCommand('public', [])).toBe(0);
    const out = said.mock.calls.map(([line]) => String(line)).join('\n');
    expect(out).toContain('Kept: 1 names, 2 sites, 1 facts, 0 topics, 1 place.');
    expect(out).toContain('Left out: "Write to ada@acme.example" (an email address).');
    expect(readNotesForTest().ranAt ?? {}).toEqual({});
  } finally {
    said.mockRestore();
    warned.mockRestore();
  }
});

test('with no public file only a home lens runs, and with one a web lens gets its brief', () => {
  expect(briefJson()).toMatchObject({ lens: 'brain', agent: 'home-lens' });
  writeNotes({
    notes: [note({ lens: 'brain', source: 'task:aa-001' }), note({ id: 'n-2', lens: 'waiting', source: 'pr:1' })]
  });
  mkdirSync(dirname(FILES.PUBLIC), { recursive: true });
  writeFileSync(FILES.PUBLIC, PUBLIC);
  expect(briefJson()).toMatchObject({
    lens: 'public-drift',
    agent: 'scout',
    prompt: expect.stringContaining('Acme Widgets')
  });
});

test('a lens whose notes go unanswered waits two days longer for its turn, and is never dropped', () => {
  const unheard = { lastAt: '2026-11-14T09:00:00+08:00', notes: 6, started: 0, dismissed: 0, ignored: 5 };
  const heard = { lastAt: '2026-11-15T09:00:00+08:00', notes: 2, started: 1, dismissed: 0, ignored: 0 };
  expect(pickLens({ brain: unheard, signals: heard }, ['brain', 'signals'])).toBe('signals');
  expect(pickLens({ brain: { ...unheard, started: 1 }, signals: heard }, ['brain', 'signals'])).toBe('brain');
  const later = { ...heard, lastAt: '2026-11-17T09:00:00+08:00' };
  expect(pickLens({ brain: unheard, signals: later }, ['brain', 'signals'])).toBe('brain');
});
