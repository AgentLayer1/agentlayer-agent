import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { z } from 'zod';
import { FILES } from '@/config';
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
  workspace: '',
  prompt: `Work on ${source}, then stop.`
});

interface Answer {
  added: { id: string }[];
  retired: { id: string }[];
  keptShowing: { id: string; reason: string }[];
}

const add = (args: { proposals?: ReturnType<typeof proposal>[]; retire?: { id: string; reason: string; for?: string }[] }) => {
  const [tool] = tools;
  if (!tool) {
    throw new Error('proposal_add is missing');
  }
  return tool.handler({ proposals: args.proposals ?? [], retire: args.retire ?? [] }) as Promise<Answer>;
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
