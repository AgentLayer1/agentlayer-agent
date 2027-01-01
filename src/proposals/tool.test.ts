import { afterAll, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { FILES, FOLDERS } from '@/config';
import { decideMessage } from '@/messages/decide';
import { proposalMessages } from './kind';
import { readProposalLedger } from './ledger';
import { tools } from './tool';

const proposal = (source: string) => ({
  source,
  title: `Do ${source}`,
  trigger: 'Something happened',
  quote: '',
  detail: 'It does the thing and stops.',
  reach: 'Drafts only.',
  estimate: '5m',
  due: '',
  folder: '',
  prompt: `Work on ${source}, then stop.`
});

interface Answer {
  added: { id: string }[];
  retired: { id: string }[];
  refused: { source: string; reason: string }[];
  keptShowing: { id: string; reason: string }[];
}

const add = (args: { proposals?: (ReturnType<typeof proposal> & { close_task?: boolean; draft?: string })[]; retire?: { id: string; reason: string; for?: string; covered_by?: string }[] }) => {
  const [tool] = tools;
  if (!tool) {
    throw new Error('proposal_add is missing');
  }
  return tool.handler({ responsibility: '', proposals: (args.proposals ?? []).map((card) => ({ close_task: false, draft: '', ...card })), retire: args.retire ?? [] }) as Promise<Answer>;
};

test('a retired card goes, and one already proposed is refused, in one call', async () => {
  rmSync(FILES.PROPOSALS, { force: true });
  const { added } = await add({
    proposals: [proposal('task:aa-001'), proposal('task:aa-002'), proposal('task:aa-003')]
  });
  const [, second] = added.map(({ id }) => id);
  // task:aa-003 is already waiting, so it is refused.
  const answer = await add({ proposals: [proposal('task:aa-003')], retire: [{ id: second ?? '', reason: 'the task closed' }] });
  expect(answer.added).toEqual([]);
  expect(answer.retired.map(({ id }) => id)).toEqual([second]);
  expect(readProposalLedger().proposals.map(({ state }) => state)).toEqual(['waiting', 'retired', 'waiting']);
  rmSync(FILES.PROPOSALS, { force: true });
});

test("the responsibility proposing is a responsibility's name or empty, and Later promises only 08:00", () => {
  const [tool] = tools;
  if (!tool) {
    throw new Error('proposal_add is missing');
  }
  const takes = (responsibility: string) =>
    z.object(tool.inputSchema).safeParse({ responsibility, proposals: [proposal('task:aa-001')] }).success;
  expect(['', 'pr-replies', 'brain'].map(takes)).toEqual([true, true, true]);
  expect(['PR Replies', '../tasks', '-x'].map(takes)).toEqual([false, false, false]);
  expect(tool.description).toContain('Later (back at 08:00)');
});

test('a call with nothing to add or retire is refused', async () => {
  await expect(add({})).rejects.toThrow('Pass proposals to add, retire to withdraw, or both.');
});

describe('a card that closes a task', () => {
  const project = resolve(FOLDERS.PROJECTS, 'close-acme');
  const file = (id: string): string => resolve(project, 'tasks', `${id}-x.md`);
  const task = (id: string, status: string): void =>
    writeFileSync(
      file(id),
      `---\nschema: 1\nid: ${id}\ntitle: ${id}\ntype: task\nstatus: ${status}\npriority: P2\nproject: close-acme\ncreated: 2026-01-01\nupdated: 2026-01-02\n---\n\n## Description\n\nx\n\n## Checklist\n\n## Thread\n`
    );
  beforeEach(() => {
    rmSync(FILES.PROPOSALS, { force: true });
    mkdirSync(resolve(project, 'tasks'), { recursive: true });
    writeFileSync(resolve(project, 'README.md'), '# Close\n');
    task('ca-001', 'open');
    task('ca-002', 'done');
  });
  afterAll(() => {
    rmSync(project, { recursive: true, force: true });
    rmSync(FILES.PROPOSALS, { force: true });
  });

  const closing = (source: string) => ({ ...proposal(source), prompt: '', close_task: true, trigger: 'Build 624 is live on the store page' });
  const press = (id: string) =>
    decideMessage(proposalMessages, id, 'start', { home: FOLDERS.HOME, adapters: [], env: {}, now: new Date() });

  test('closes it in one press with no session, notes what proved it, and does nothing the second time', async () => {
    const [card] = (await add({ proposals: [closing('task:ca-001')] })).added;
    expect(press(card?.id ?? '')).toMatchObject({ status: 'applied', line: expect.stringContaining('ca-001 is closed') });
    const text = readFileSync(file('ca-001'), 'utf-8');
    expect(text).toContain('status: done');
    expect(text).toContain('What showed it finished: Build 624 is live on the store page');
    expect(press(card?.id ?? '')).toMatchObject({ status: 'unchanged' });
  });

  test('a card on the task retires for a newer one that covers it, by the ids alone; one on no real task never does', async () => {
    const post = async (source: string) => (await add({ proposals: [proposal(source)] })).added[0]?.id ?? '';
    const [old, stray] = [await post('task:ca-001'), await post('tasks:ca-404-old')];
    setSystemTime(new Date(Date.now() + 2_000));
    try {
      const [next, strayNext] = [await post('tasks:ca-001-next'), await post('tasks:ca-404-next')];
      const answer = await add({ retire: [{ id: old, reason: 'overtaken', covered_by: next }, { id: stray, reason: 'overtaken', covered_by: strayNext }] });
      expect(answer.retired.map(({ id }) => id)).toEqual([old]);
      expect(answer.keptShowing).toEqual([{ id: stray, reason: `${strayNext} is no newer card waiting on the same task` }]);
    } finally {
      setSystemTime();
    }
  });

  test('a session card on a finished task is refused with what to do, never taken and swept away', async () => {
    const answer = await add({ proposals: [proposal('task:ca-002:follow-up'), proposal('tasks:follow-up')] });
    expect(answer.refused.map(({ source, reason }) => [source, reason])).toEqual([
      ['task:ca-002:follow-up', 'ca-002 is closed: follow-up work needs a key of its own, without the id']
    ]);
    expect(answer.added).toHaveLength(1);
  });

  test('says so when the task closed meanwhile, and comes back when the task is gone', async () => {
    const [card] = (await add({ proposals: [closing('task:ca-001')] })).added;
    task('ca-001', 'done');
    expect(press(card?.id ?? '')).toMatchObject({ status: 'applied', line: 'ca-001 was already closed.' });
    rmSync(FILES.PROPOSALS, { force: true });
    task('ca-001', 'open');
    const [second] = (await add({ proposals: [closing('task:ca-001')] })).added;
    rmSync(file('ca-001'));
    expect(press(second?.id ?? '')).toMatchObject({ status: 'failed' });
    expect(readProposalLedger().proposals[0]?.state).toBe('waiting');
  });

  test('is refused for a task that is closed or missing, or a source that names none; a good card beside it still goes in', async () => {
    const answer = await add({
      proposals: [closing('task:ca-002'), closing('task:ca-404'), closing('gh:acme/app#7'), closing('tidy:task:ca-001'), { ...proposal('sync'), prompt: '' }, closing('task:ca-001')]
    });
    expect(answer.added).toHaveLength(1);
    expect(answer.refused.map(({ source }) => source)).toEqual(['task:ca-002', 'task:ca-404', 'gh:acme/app#7', 'tidy:task:ca-001', 'sync']);
    expect(answer.refused.at(-1)?.reason).toBe('a session needs its prompt');
  });
});

test('a card that opens on a skill only the operator may start is refused, in either host’s spelling', async () => {
  rmSync(FILES.PROPOSALS, { force: true });
  const opensOn = (source: string, prompt: string) => ({ ...proposal(source), prompt });
  const { added, refused } = await add({
    proposals: [
      opensOn('a', '/agentlayer:release now'),
      opensOn('b', '$agentlayer:discuss task:aa-001'),
      opensOn('c', '/init'),
      opensOn('d', '/release-notes for acme'),
      opensOn('e', '/agentlayer:briefing evening'),
      opensOn('f', 'Say what /agentlayer:release does.')
    ]
  });
  expect(refused.map(({ source }) => source)).toEqual(['a', 'b', 'c']);
  expect(added).toHaveLength(3);
  rmSync(FILES.PROPOSALS, { force: true });
});

describe('a card that brings a draft', () => {
  const drafts = resolve(FOLDERS.REPORTS, 'drafts');
  beforeEach(() => {
    rmSync(FILES.PROPOSALS, { force: true });
    mkdirSync(drafts, { recursive: true });
    writeFileSync(resolve(drafts, 'reply.md'), 'Dear Ada,\n');
    writeFileSync(resolve(FOLDERS.REPORTS, 'other.md'), 'x');
  });
  afterAll(() => {
    rmSync(drafts, { recursive: true, force: true });
    rmSync(resolve(FOLDERS.REPORTS, 'other.md'), { force: true });
    rmSync(FILES.PROPOSALS, { force: true });
  });
  const drafted = (draft: string) => ({ ...proposal('task:aa-001'), draft });

  test('opens its session on the draft, and only a file under reports/drafts/ will do', async () => {
    const refused = await add({ proposals: ['reports/other.md', 'reports/drafts/../other.md', 'reports/drafts/none.md', '/etc/hosts', 'reports/drafts'].map(drafted) });
    expect([refused.added.length, new Set(refused.refused.map(({ reason }) => reason))]).toEqual([0, new Set(['no such file under reports/drafts/'])]);
    await add({ proposals: [drafted('reports/drafts/reply.md')] });
    const [card] = readProposalLedger().proposals;
    expect(card?.draft).toBe('reports/drafts/reply.md');
    const prompt = card ? proposalMessages.prompt(card) : '';
    expect(prompt).toContain(`${resolve(FOLDERS.HOME, 'reports/drafts/reply.md')}. Read it first`);
    expect(prompt).toEndWith('Work on task:aa-001, then stop.');
  });
});
