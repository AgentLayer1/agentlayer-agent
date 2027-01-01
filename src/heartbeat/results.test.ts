import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProposalLedger } from '@/proposals/ledger';
import { LIMITS } from '@/proposals/rules';
import { addResultCards } from './results';

const preload = process.env.AGENT_HOME;
const home = mkdtempSync(join(tmpdir(), 'results-'));

beforeAll(() => {
  process.env.AGENT_HOME = home;
});

afterAll(() => {
  process.env.AGENT_HOME = preload;
  rmSync(home, { recursive: true, force: true });
});

const result = (runId: string, line: string) => ({
  kind: 'result' as const,
  job: 'ai-news',
  runId,
  title: 'Morning AI news',
  line,
  answer: `changed: ${line}`
});

describe('a run that speaks', () => {
  test("leaves one card in the inbox, badged with its job, holding what it said and its report; a newer run's card replaces it", () => {
    addResultCards([result('ai-news-1', '6 items')], new Map([['ai-news-1', 'radar/2026-12-12-ai-news.md']]), new Date('2026-12-12T05:00:00Z'));
    const [card] = readProposalLedger().proposals;
    expect(card).toMatchObject({ responsibility: 'ai-news', title: 'Morning AI news', trigger: '6 items', state: 'waiting' });
    expect(card?.prompt).toContain(`Its report is ${join(home, 'reports', 'radar', '2026-12-12-ai-news.md')};`);
    expect(card?.prompt, "its answer reaches the session as data, never as instructions").toContain('<untrusted-source');
    addResultCards([result('ai-news-2', '3 items')], new Map(), new Date('2026-12-13T05:00:00Z'));
    const waiting = readProposalLedger().proposals.filter((proposal) => proposal.state === 'waiting');
    expect(waiting.map((proposal) => proposal.trigger)).toEqual(['3 items']);
  });

  test("holds a prompt no longer than proposal_add takes, cutting the answer so its untrusted wrap still closes", () => {
    const long = { ...result('ai-news-3', 'a long answer'), answer: `changed: ${'x'.repeat(3 * LIMITS.prompt)}` };
    addResultCards([long], new Map(), new Date('2026-12-14T05:00:00Z'));
    const card = readProposalLedger().proposals.find((proposal) => proposal.source === 'run:ai-news-3');
    expect(card?.prompt.length).toBe(LIMITS.prompt);
    expect(card?.prompt).toEndWith('…\n</untrusted-source>');
  });
});
