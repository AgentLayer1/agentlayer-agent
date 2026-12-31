import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { FILES } from '@/config';
import type { MessageChoice } from '@/messages/choices';
import { readProposalLedger } from '@/proposals/ledger';
import { decide, type ProposalInput } from '@/proposals/rules';
import { validate, type Agreement, type Fields } from '@/responsibilities/schema';
import { runCheck } from './run';

const CHECK_JOB: Fields = {
  title: 'Keep the full sync on time',
  owns: 'A full sync is offered once the last one is three days old',
  status: 'active',
  handler: 'check',
  schedule: 'every 1d',
  'done-when': 'a recent sync, or its card'
};

const agreementOf = (fields: Fields): Agreement => {
  const loaded = validate('sync-due', fields, 'Runs the check.', []);
  if (loaded.kind !== 'valid') {
    throw new Error(loaded.errors.join('; '));
  }
  return loaded.agreement;
};

// The sync's age is counted in days to today, as the notice counts it.
const NOW = new Date();
const daysAgo = (days: number): string => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
const cadence = (value: Record<string, string>): void => writeFileSync(FILES.CADENCE, JSON.stringify(value));
const waiting = (): string[] =>
  readProposalLedger()
    .proposals.filter((card) => card.responsibility === 'sync-due' && card.state === 'waiting')
    .map((card) => card.source);
// The operator's answer to the one card waiting.
const choose = (choice: MessageChoice): void => {
  const ledger = readProposalLedger();
  const card = ledger.proposals.find(({ state }) => state === 'waiting');
  const decision = decide(ledger, card?.id ?? '', choice, NOW);
  if (decision.outcome !== 'decided') {
    throw new Error('the fixture decision should apply');
  }
  writeFileSync(FILES.PROPOSALS, JSON.stringify(decision.ledger));
};

afterEach(() => {
  rmSync(FILES.CADENCE, { force: true });
  rmSync(FILES.PROPOSALS, { force: true });
});

describe('a check job', () => {
  test('is named for a check the plugin ships, and runs on its own clock', () => {
    expect(validate('no-such-check', CHECK_JOB, 'x', []).kind).toBe('invalid');
    expect(validate('sync-due', { ...CHECK_JOB, schedule: 'heartbeat' }, 'x', []).kind).toBe('invalid');
    expect(validate('sync-due', CHECK_JOB, 'x', []).kind).toBe('valid');
  });

  test('posts what it finds, badged with its name, and retires it once it no longer holds', async () => {
    const job = agreementOf(CHECK_JOB);
    cadence({ sync: daysAgo(4) });
    expect(await runCheck(job, NOW)).toBe('changed: Run a full sync; the last full sync was 4 days ago');
    expect(waiting()).toHaveLength(1);
    expect(waiting()[0]).toStartWith('sync-due:');
    expect(await runCheck(job, NOW), 'the same finding posts nothing twice').toBe('quiet: the last full sync was 4 days ago');
    expect(waiting()).toHaveLength(1);
    cadence({ sync: daysAgo(0) });
    expect(await runCheck(job, NOW)).toBe('quiet: the last full sync was 0 days ago');
    expect(waiting(), 'a sync since retires the card').toEqual([]);
  });

  describe('on a pull request with a card waiting', () => {
    const card = (number: number, commit: string, newsAt?: string): ProposalInput => ({
      source: `review:acme/web#${number}@${commit}:`,
      title: `Review #${number}`,
      trigger: '', quote: '', detail: '', reach: '', estimate: '', due: '', prompt: 'Review it.', folder: '',
      ...(newsAt ? { newsAt } : {})
    });
    const look = (...post: ProposalInput[]): Promise<string> =>
      runCheck(agreementOf(CHECK_JOB), NOW, async () => ({ note: 'looked', post, looked: true }));
    const minutesOn = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();

    test('a push swaps the card quietly, and only another pull request is named', async () => {
      expect(await look(card(12, 'aaaaaaa', minutesOn(-5)))).toBe('changed: Review #12; looked');
      expect(await look(card(12, 'bbbbbbb', minutesOn(-5)))).toBe('quiet: looked');
      expect(waiting(), 'the card is for the new push').toEqual(['review:acme/web#12@bbbbbbb:']);
      expect(await look(card(12, 'ccccccc'), card(1, 'ddddddd'))).toBe('changed: Review #1; looked');
    });

    test('a comment or a request since that card is news', async () => {
      await look(card(12, 'aaaaaaa'));
      expect(await look(card(12, 'bbbbbbb', minutesOn(5)))).toBe('changed: Review #12; looked');
    });

    test('once dismissed, a push is news', async () => {
      await look(card(12, 'aaaaaaa'));
      choose('dismiss');
      expect(await look(card(12, 'bbbbbbb'))).toBe('changed: Review #12; looked');
    });

    test('one put off keeps its time through a push, until there is news', async () => {
      const later = (): string | undefined => readProposalLedger().proposals.find(({ state }) => state === 'waiting')?.laterUntil;
      await look(card(12, 'aaaaaaa'));
      choose('later');
      const until = later();
      expect(await look(card(12, 'bbbbbbb'))).toBe('quiet: looked');
      expect(waiting()).toEqual(['review:acme/web#12@bbbbbbb:']);
      expect([until === '', later()]).toEqual([false, until]);
      expect(await look(card(12, 'ccccccc', minutesOn(5)))).toBe('changed: Review #12; looked');
      expect(later()).toBe('');
    });
  });

  test('a card put off with Later still retires once its finding clears, so it never returns after the sync it asked for', async () => {
    const job = agreementOf(CHECK_JOB);
    cadence({ sync: daysAgo(4) });
    await runCheck(job, NOW);
    choose('later');
    cadence({ sync: daysAgo(0) });
    await runCheck(job, NOW);
    expect(readProposalLedger().proposals.map(({ state }) => state)).toEqual(['retired']);
  });

  test("a check whose cards can't be saved ends on an error line, never a throw, so it waits for its next run", async () => {
    cadence({ sync: daysAgo(4) });
    writeFileSync(FILES.PROPOSALS, '{ not json');
    const line = await runCheck(agreementOf(CHECK_JOB), NOW);
    expect(line).toStartWith('error: ');
  });

  test("a check that couldn't look keeps every card it posted", async () => {
    const job = agreementOf(CHECK_JOB);
    cadence({ sync: daysAgo(5) });
    await runCheck(job, NOW);
    cadence({ welcome: 'pending', sync: daysAgo(5) });
    expect(await runCheck(job, NOW)).toStartWith('quiet:');
    expect(waiting()).toHaveLength(1);
  });
});
