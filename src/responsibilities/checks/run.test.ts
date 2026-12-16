import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { FILES } from '@/config';
import { readProposalLedger } from '@/proposals/ledger';
import { decide } from '@/proposals/rules';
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

  test('a card put off with Later still retires once its finding clears, so it never returns after the sync it asked for', async () => {
    const job = agreementOf(CHECK_JOB);
    cadence({ sync: daysAgo(4) });
    await runCheck(job, NOW);
    const [card] = readProposalLedger().proposals;
    const putOff = card ? decide(readProposalLedger(), card.id, 'later', NOW) : null;
    if (putOff?.outcome !== 'decided') {
      throw new Error('the fixture decision should apply');
    }
    writeFileSync(FILES.PROPOSALS, JSON.stringify(putOff.ledger));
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
