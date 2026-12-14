import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { EMPTY_BOOK } from '@/responsibilities/ledger';
import { gatherCards, jobsOnDuty, withoutReplaced } from '@/responsibilities/status';

const base = mkdtempSync(join(tmpdir(), 'responsibility-status-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const scoutLine = (): string | undefined =>
  gatherCards({ home: join(base, 'home'), plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') }, new Date(), EMPTY_BOOK).find(
    (card) => card.name === 'scout'
  )?.line;

describe('gatherCards', () => {
  test('the scout says it waits for notes while they are off, and runs as usual once they are on', () => {
    const before = process.env.AGENT_NOTES_SCOUT;
    try {
      delete process.env.AGENT_NOTES_SCOUT;
      expect(scoutLine()).toBe('waits for notes: /agentlayer:configure-skills → Notes turns them on');
      process.env.AGENT_NOTES_SCOUT = 'true';
      expect(scoutLine()).toBe('not run yet');
    } finally {
      if (before === undefined) {
        delete process.env.AGENT_NOTES_SCOUT;
      } else {
        process.env.AGENT_NOTES_SCOUT = before;
      }
    }
  });
});

describe('jobsOnDuty', () => {
  test('names each job on duty and the shipped job a home copy replaces, never one left off', () => {
    const home = join(base, 'duty');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'morning-brief.md'), '---\nstatus: pilot\n---\n');
    const wrap = readFileSync(resolve(FOLDERS.ROOT, 'responsibilities', 'evening-wrap.md'), 'utf8');
    writeFileSync(join(home, 'acme-wrap.md'), wrap.replace('status: proposed', 'status: pilot\nreplaces: evening-wrap'));
    const cards = gatherCards({ home, plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') }, new Date(), EMPTY_BOOK);
    expect(cards.find((card) => card.name === 'acme-wrap')?.group, 'the copy loads and is on').toBe('pilot');
    const onDuty = jobsOnDuty(cards);
    expect([...onDuty]).toEqual(expect.arrayContaining(['morning-brief', 'acme-wrap', 'evening-wrap']));
    expect(onDuty.has('weekly-goals'), 'a job still offered is sync’s to ask about').toBe(false);
  });
});

describe('withoutReplaced', () => {
  const builtin = resolve(FOLDERS.ROOT, 'responsibilities');
  const copyHome = (name: string, wrapStatus?: string): string => {
    const home = join(base, name);
    mkdirSync(home, { recursive: true });
    const wrap = readFileSync(join(builtin, 'evening-wrap.md'), 'utf8');
    writeFileSync(join(home, 'acme-wrap.md'), wrap.replace('status: proposed', 'status: pilot\nreplaces: evening-wrap'));
    if (wrapStatus) {
      writeFileSync(join(home, 'evening-wrap.md'), `---\nstatus: ${wrapStatus}\n---\n`);
    }
    return home;
  };
  const names = (home: string): string[] => withoutReplaced(gatherCards({ home, plugins: [], builtin }, new Date(), EMPTY_BOOK)).map((card) => card.name);

  test('a shipped job left off drops out while a copy on duty replaces it, and other offered jobs stay', () => {
    const shown = names(copyHome('replaced'));
    expect(shown).toContain('acme-wrap');
    expect(shown).not.toContain('evening-wrap');
    expect(shown).toContain('weekly-goals');
  });

  test('a shipped job switched on beside its copy stays, so the double shows', () => {
    expect(names(copyHome('both-on', 'pilot'))).toEqual(expect.arrayContaining(['acme-wrap', 'evening-wrap']));
  });
});
