import { afterAll, describe, expect, test } from 'bun:test';
import { dropRequest, readDay, readRequests, readState, writeDay, writeState } from '@/responsibilities/ledger';
import { EMPTY_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { FOLDERS } from '@/config';
import { briefOf, DAILY_ALERTS, planDue, recordEnd, recordStart, runnerAgentOf, scratchOf } from '@/responsibilities/runner';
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
  test("a shipped file names its scripts by the plugin's folder, and each run gets its own scratch folder to write in", () => {
    const agent = runnerAgentOf(
      agreementOf('pr-replies', { tools: ['Read'], commands: ['bun ${CLAUDE_PLUGIN_ROOT}/skills/engineer/scripts/pr-report.ts', 'pnpm test'] }),
      'acme',
      PLUGIN_TOOLS
    );
    expect(agent.commands).toEqual([`bun ${join(FOLDERS.ROOT, 'skills/engineer/scripts/pr-report.ts')}`, 'pnpm test']);
    expect(agent.writeRoots).toContain(scratchOf('pr-replies'));
    expect(briefOf(agreementOf('pr-replies'), EMPTY_STATE, NOW)).toContain(scratchOf('pr-replies'));
  });
});

describe('planDue', () => {
  const states: Record<string, ResponsibilityState> = {
    reviews: { ...EMPTY_STATE, lastRunAt: '2026-12-10T04:30:00Z' },
    capped: { ...EMPTY_STATE, day: DAY, runsToday: 4 },
    busy: { ...EMPTY_STATE, state: 'running' }
  };
  const plan = (requests: { name: string }[] = [], homeRuns = 0) =>
    planDue({
      agreements: ['my-prs', 'reviews', 'inbox', 'capped', 'busy', 'paused'].map((name) =>
        agreementOf(name, name === 'paused' ? { status: 'paused' } : {})
      ),
      stateOf: (name) => states[name] ?? EMPTY_STATE,
      requests: requests.map((request) => ({ ...request, verb: 'run' as const, at: NOW.toISOString(), file: '' })),
      homeRunsToday: homeRuns,
      homeCap: 24,
      day: DAY,
      now: NOW
    });

  test("due ones in order, the heartbeat's own first; not yet due, running, paused and capped ones left out", () => {
    const result = plan();
    expect(result.due.map((item) => item.name)).toEqual(['inbox', 'my-prs']);
    expect(result.skipped).toEqual([{ name: 'capped', skip: 'cap' }]);
    expect(result.nextAt).toBe(NOW.toISOString());
  });

  test('an asked-for run goes first even before it is due', () => {
    expect(plan([{ name: 'reviews' }]).due.map((item) => `${item.name}:${item.why}`)).toEqual(['reviews:requested', 'inbox:scheduled', 'my-prs:scheduled']);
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

  test('a start marks it running, spends its request and counts the run; a changed end reports and alerts', async () => {
    const dir = mkdtempSync(join(base, 'run-'));
    dropRequest('my-prs', 'run', NOW.toISOString(), dir);
    recordStart('my-prs', NOW, dir);
    expect(readState('my-prs', dir).state).toBe('running');
    expect(readRequests(dir)).toEqual([]);
    expect(readDay(DAY, dir).runs).toBe(1);
    const log: string[] = [];
    const result = await recordEnd(agreementOf('my-prs'), 'Did things.\nchanged: 2 threads answered', NOW, deps(log), { dir });
    expect(result).toMatchObject({ outcome: 'changed', line: '2 threads answered', alerted: 'cmux' });
    expect(log).toEqual(['report:my-prs', 'alert:Nova · my-prs:2 threads answered']);
    const state = readState('my-prs', dir);
    expect(state.state).toBe('idle');
    expect(state.history[0]?.report).toBe('reports/responsibilities/2026-12-10-1300-my-prs.md');
    expect(state.nextDueAt).toBe('2026-12-10T07:00:00.000Z');
  });

  test('a quiet end writes no report and stays silent; past the day’s alert cap nothing more is sent', async () => {
    const dir = mkdtempSync(join(base, 'quiet-'));
    writeState('my-prs', EMPTY_STATE, dir);
    const log: string[] = [];
    await recordEnd(agreementOf('my-prs'), 'quiet: nothing owed', NOW, deps(log), { dir });
    expect(log).toEqual([]);
    writeDay({ day: DAY, runs: 0, notifications: DAILY_ALERTS }, dir);
    const capped = await recordEnd(agreementOf('my-prs'), 'needs-you: push 2 commits', NOW, deps(log), { dir });
    expect(capped.alerted).toBeNull();
    expect(log).toEqual(['report:my-prs']);
  });
});
