import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { EMPTY_BOOK } from '@/responsibilities/ledger';
import { EMPTY_STATE } from '@/responsibilities/rules';
import { coveredOnDuty, gatherCards, withoutReplaced } from '@/responsibilities/status';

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

describe('coveredOnDuty', () => {
  test('names what each job on duty covers, a copy taking what the job it replaces covers, never a job left off', () => {
    const home = join(base, 'duty');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'morning-brief.md'), '---\nstatus: pilot\n---\n');
    const wrap = readFileSync(resolve(FOLDERS.ROOT, 'responsibilities', 'evening-wrap.md'), 'utf8');
    writeFileSync(
      join(home, 'acme-wrap.md'),
      wrap.replace('status: proposed', 'status: pilot\nreplaces: evening-wrap').replace('covers: [briefing-evening]\n', '')
    );
    const cards = gatherCards({ home, plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') }, new Date(), EMPTY_BOOK);
    const copy = cards.find((card) => card.name === 'acme-wrap');
    expect(copy?.group, 'the copy loads and is on').toBe('pilot');
    expect(copy?.covers, 'it declares nothing of its own').toEqual([]);
    expect(copy?.settings, 'replaces is the agreement’s, never a setting handed to the run').not.toHaveProperty('replaces');
    expect([...coveredOnDuty(cards, false)].toSorted()).toEqual(['briefing-evening', 'briefing-morning']);
    expect([...coveredOnDuty(cards, true)], 'a heartbeat that is off writes none of it').toEqual([]);
  });

  test('leaves to sync the work that needs a model where only checks run, and says so on its card', () => {
    const home = join(base, 'checks-only');
    mkdirSync(home, { recursive: true });
    ['morning-brief', 'weekly-goals'].forEach((name) => writeFileSync(join(home, `${name}.md`), '---\nstatus: pilot\n---\n'));
    const roots = { home, plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') };
    const cards = gatherCards(roots, new Date(), EMPTY_BOOK, true);
    const cardFor = (name: string) => cards.find((card) => card.name === name);
    expect(cardFor('morning-brief')).toMatchObject({ line: 'needs AI', needsAi: true });
    expect(cardFor('morning-brief')?.nextDueAt).toBeUndefined();
    expect(cardFor('weekly-goals')?.needsAi).toBeUndefined();
    expect(cardFor('weekly-goals')?.nextDueAt).toBeDefined();
    expect([...coveredOnDuty(cards, false)]).not.toContain('briefing-morning');
    expect([...coveredOnDuty(cards, false)]).toContain('goals-week');
    expect([...coveredOnDuty(gatherCards(roots, new Date(), EMPTY_BOOK, false), false)]).toContain('briefing-morning');

    for (const state of ['error', 'waiting'] as const) {
      const book = { ...EMPTY_BOOK, jobs: { 'morning-brief': { ...EMPTY_STATE, state, lastLine: 'it broke', waitingOn: 'Acme’s reply' } } };
      const briefWith = (checksOnly: boolean) => gatherCards(roots, new Date(), book, checksOnly).find((card) => card.name === 'morning-brief');
      const line = briefWith(false)?.line ?? '';
      expect(line).toContain(state === 'error' ? 'it broke' : 'Acme’s reply');
      expect(briefWith(true), 'it still says why').toMatchObject({ group: state, line, needsAi: true });
      expect([...coveredOnDuty(gatherCards(roots, new Date(), book, true), false)], 'and won’t be written here either').not.toContain('briefing-morning');
    }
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
