import { afterAll, describe, expect, test } from 'bun:test';
import { emitEvent, readInbox } from '@/heartbeat/inbox';
import { dayOf, jobOf, readBook, updateBook, updateJob } from '@/responsibilities/ledger';
import { EMPTY_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { briefOf, DAILY_ALERTS, lostRuns, planDue, recordEnd, recordStart, runnerAgentOf, scratchOf } from '@/responsibilities/runner';
import { validate, type Agreement, type Fields } from '@/responsibilities/schema';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'responsibility-runner-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const agreementOf = (name: string, fields: Fields = {}): Agreement => {
  const loaded = validate(
    name,
    { title: name, owns: `${name} owned`, status: 'active', schedule: 'every 2h', review: '2027-01-10', 'done-when': 'done', ...fields },
    'Do the job.',
    []
  );
  if (loaded.kind !== 'valid') {
    throw new Error(loaded.errors.join('; '));
  }
  return loaded.agreement;
};

const NOW = new Date('2026-12-10T05:00:00Z');
const DAY = '2026-12-10';
const PLUGIN_TOOLS = new Set(['github_sweep', 'github_review_draft', 'task_query']);

describe('runnerAgentOf', () => {
  test("names the plugin's own tools by their MCP name and keeps host and other servers' tools as written", () => {
    const agent = runnerAgentOf(agreementOf('my-prs', { tools: ['github_sweep', 'Read', 'mcp__xcode__BuildProject'] }), 'acme', PLUGIN_TOOLS);
    expect(agent.agentName).toBe('resp-my-prs');
    expect(agent.tools).toEqual(['mcp__plugin_acme_agent__github_sweep', 'Read', 'mcp__xcode__BuildProject', 'ToolSearch', 'SubagentHandback']);
    expect(agent.omitClaudeMd).toBe(false);
  });

  test('a grant adds what it needs: the review-draft tool, or the shell for commits in its worktree', () => {
    const agent = runnerAgentOf(
      agreementOf('my-prs', { tools: ['Read'], grants: ['github_review_draft', 'git-commit-in-worktree'], context: 'lean' }),
      'acme',
      PLUGIN_TOOLS
    );
    expect(agent.tools).toContain('mcp__plugin_acme_agent__github_review_draft');
    expect(agent.tools).toContain('Bash');
    expect(agent.omitClaudeMd).toBe(true);
  });
});

describe('commands and scratch', () => {
  test('each run gets its own scratch folder to write in, and keeps the worktrees its earlier runs left', () => {
    const agent = runnerAgentOf(agreementOf('pr-replies', { tools: ['Read'] }), 'acme', PLUGIN_TOOLS, ['/code/acme-pr-12']);
    expect(agent.writeRoots).toContain(scratchOf('pr-replies'));
    expect(agent.worktrees).toEqual(['/code/acme-pr-12']);
    expect(briefOf(agreementOf('pr-replies'), EMPTY_STATE, NOW)).toContain(scratchOf('pr-replies'));
  });
});

describe('a feeder of the proposals deck', () => {
  test('gets the card method and the open sessions and workspaces in its brief; any other job gets neither', () => {
    const feed = { sessions: 'a1b2 · 20m · main · the tax reply', workspaces: ['Reviews'] };
    const feeder = briefOf(agreementOf('tasks', { tools: ['proposal_add', 'task_query'] }), EMPTY_STATE, NOW, feed);
    expect(feeder).toContain('## Proposing sessions');
    expect(feeder).toContain('a1b2 · 20m · main · the tax reply');
    expect(feeder).toContain('- Reviews');
    expect(briefOf(agreementOf('pr-replies', { tools: ['github_sweep'] }), EMPTY_STATE, NOW, feed)).not.toContain('## Proposing sessions');
  });
});

describe('planDue', () => {
  const states: Record<string, ResponsibilityState> = {
    reviews: { ...EMPTY_STATE, lastRunAt: '2026-12-10T04:30:00Z' },
    capped: { ...EMPTY_STATE, day: DAY, runsToday: 4 },
    busy: { ...EMPTY_STATE, state: 'running' }
  };
  const plan = (requested: string[] = [], homeRuns = 0) =>
    planDue({
      agreements: ['my-prs', 'reviews', 'inbox', 'capped', 'busy', 'paused'].map((name) =>
        agreementOf(name, name === 'paused' ? { status: 'paused' } : {})
      ),
      stateOf: (name) => states[name] ?? EMPTY_STATE,
      requested,
      homeRunsToday: homeRuns,
      homeCap: 24,
      day: DAY,
      now: NOW
    });

  test('due ones in name order; not yet due, running, paused and capped ones left out', () => {
    const result = plan();
    expect(result.due.map((item) => item.name)).toEqual(['inbox', 'my-prs']);
    // The clock waits for the next one that could still start: neither those starting now nor the capped one.
    expect(result.nextAt).toBe('2026-12-10T06:30:00.000Z');
  });

  test('a review date passed this week still runs; the term pauses it only a week on', () => {
    const due = planDue({
      agreements: [agreementOf('late', { review: '2026-12-08' }), agreementOf('stale', { review: '2026-11-20' })],
      stateOf: () => EMPTY_STATE,
      requested: [],
      homeRunsToday: 0,
      homeCap: 24,
      day: DAY,
      now: NOW
    }).due;
    expect(due.map((item) => item.name)).toEqual(['late']);
  });

  test('an asked-for run goes first even before it is due', () => {
    expect(plan(['reviews']).due.map((item) => item.name)).toEqual(['reviews', 'inbox', 'my-prs']);
  });

  test("a card job comes due on its own clock, outside the queue, and its next time wakes the clock", () => {
    const card = agreementOf('weekly-goals', { handler: 'card', schedule: '0 8 * * 1', card: 'Set the goals', prompt: 'Run goals.' });
    const plan = (lastRunAt: string) =>
      planDue({ agreements: [card], stateOf: () => ({ ...EMPTY_STATE, lastRunAt }), requested: [], homeRunsToday: 0, homeCap: 24, day: DAY, now: NOW });
    const due = plan('2026-11-01T00:00:00Z');
    expect([due.due, due.cards.map(({ name }) => name)]).toEqual([[], ['weekly-goals']]);
    const later = plan(NOW.toISOString());
    expect([later.cards, typeof later.nextAt]).toEqual([[], 'string']);
  });

  test("the heartbeat's own jobs never enter the queue, even asked for: its wake runs them", () => {
    const due = planDue({
      agreements: [agreementOf('tasks', { handler: 'tasks', schedule: 'heartbeat' }), agreementOf('my-prs')],
      stateOf: () => EMPTY_STATE,
      requested: ['tasks'],
      homeRunsToday: 0,
      homeCap: 24,
      day: DAY,
      now: NOW
    }).due;
    expect(due.map((item) => item.name)).toEqual(['my-prs']);
  });

  test("the home's daily cap stops the queue part way", () => {
    expect(plan([], 23).due.map((item) => item.name)).toEqual(['inbox']);
  });
});

describe('briefOf', () => {
  test('carries the agreement, the settings, the last runs, a wait to check first, and the closing-line contract', () => {
    const brief = briefOf(
      agreementOf('my-prs', { repos: ['acme/web'], 'max-items-per-run': 3 }),
      { ...EMPTY_STATE, waitingOn: 'CI on #412', history: [{ at: '2026-12-10T01:00:00Z', outcome: 'waiting', line: 'CI on #412' }] },
      NOW
    );
    expect(brief).toContain('- repos: acme/web');
    expect(brief).toContain('At most 3 items this run');
    expect(brief).toContain('waiting: CI on #412');
    expect(brief).toContain('You were waiting on: CI on #412. Check it first.');
    expect(brief).toContain('`needs-you: <the one decision');
  });
});

describe('recordStart and recordEnd', () => {
  const deps = (log: string[]) => ({
    agentName: 'Nova',
    writeReport: async (name: string) => {
      log.push(`report:${name}`);
      return `reports/responsibilities/2026-12-10-1300-${name}.md`;
    },
    alert: async (_wanted: readonly string[], title: string, body: string) => {
      log.push(`alert:${title}:${body}`);
      return 'cmux';
    }
  });

  const bookIn = (name: string): string => join(mkdtempSync(join(base, `${name}-`)), 'jobs.json');
  const askRunNow = (inbox: string, job: string, id: string): string =>
    emitEvent({ v: 1, id, kind: 'run', source: 'cli', at: NOW.toISOString(), job }, inbox);

  test('a start marks it running, spends its Run now and counts the run; a changed end reports and alerts', async () => {
    const book = bookIn('run');
    const inbox = mkdtempSync(join(base, 'inbox-'));
    askRunNow(inbox, 'my-prs', 'run-1');
    askRunNow(inbox, 'reviews', 'run-2');
    recordStart({ name: 'my-prs' }, NOW, book, inbox);
    expect(jobOf(readBook(book), 'my-prs').state).toBe('running');
    expect(readInbox({ limit: 10, folder: inbox }).map(({ event }) => event.job)).toEqual(['reviews']);
    expect(dayOf(readBook(book), DAY).runs).toBe(1);
    const log: string[] = [];
    const result = await recordEnd(agreementOf('my-prs'), 'Did things.\nchanged: 2 threads answered', NOW, deps(log), { book });
    expect(result).toMatchObject({ outcome: 'changed', line: '2 threads answered', alerted: 'cmux' });
    expect(log).toEqual(['report:my-prs', 'alert:Nova · my-prs:2 threads answered']);
    const state = jobOf(readBook(book), 'my-prs');
    expect(state.state).toBe('idle');
    expect(state.history[0]?.report).toBe('reports/responsibilities/2026-12-10-1300-my-prs.md');
    expect(dayOf(readBook(book), DAY)).toEqual({ day: DAY, runs: 1, notifications: 1 });
  });

  test('a report or alert that fails still ends the run, so the queue never sticks on it', async () => {
    const book = bookIn('failing');
    recordStart({ name: 'my-prs' }, NOW, book, mkdtempSync(join(base, 'inbox-')));
    const failing = {
      agentName: 'Nova',
      writeReport: () => Promise.reject(new Error('disk full')),
      alert: () => Promise.reject(new Error('no cmux'))
    };
    const result = await recordEnd(agreementOf('my-prs'), 'error: the sweep hit a rate limit', NOW, failing, { book });
    expect(result).toMatchObject({ outcome: 'error', alerted: null });
    expect(jobOf(readBook(book), 'my-prs')).toMatchObject({ state: 'error', lastLine: 'the sweep hit a rate limit' });
  });

  test('the worktrees a run leaves are kept for the next run, and one since removed is dropped', async () => {
    const book = bookIn('trees');
    const tree = mkdtempSync(join(base, 'tree-'));
    await recordEnd(agreementOf('my-prs'), 'quiet: done', NOW, deps([]), { book, worktrees: [tree, join(base, 'gone')] });
    expect(jobOf(readBook(book), 'my-prs').worktrees).toEqual([tree]);
  });

  test('a run still marked running long past its timeout is lost, so its state can be freed', () => {
    const since = (minutesAgo: number): ResponsibilityState => ({
      ...EMPTY_STATE,
      state: 'running',
      since: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
    });
    const agreement = agreementOf('my-prs', { timeout: '15m' });
    expect(lostRuns([agreement], () => since(10), NOW)).toEqual([]);
    expect(lostRuns([agreement], () => since(30), NOW).map((item) => item.name)).toEqual(['my-prs']);
  });

  test('a quiet end writes no report and stays silent; past the day’s alert cap nothing more is sent', async () => {
    const book = bookIn('quiet');
    updateJob('my-prs', () => EMPTY_STATE, book);
    const log: string[] = [];
    await recordEnd(agreementOf('my-prs'), 'quiet: nothing owed', NOW, deps(log), { book });
    expect(log).toEqual([]);
    updateBook((current) => ({ next: { ...current, day: { day: DAY, runs: 0, notifications: DAILY_ALERTS } }, result: undefined }), book);
    const capped = await recordEnd(agreementOf('my-prs'), 'needs-you: push 2 commits', NOW, deps(log), { book });
    expect(capped.alerted).toBeNull();
    expect(log).toEqual(['report:my-prs']);
  });
});
