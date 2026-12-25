import { FOLDERS } from '@/config';
import { taskIdOf } from '@/messages/subject';
import { readProposalLedger, updateProposals, type Proposal } from '@/proposals/ledger';
import { addProposals, LIMITS, type ProposalInput } from '@/proposals/rules';
import { bunFlags } from '@/shared/naming';
import { truncate } from '@/status/format';
import { resolve } from 'node:path';
import { z } from 'zod';

const AUDIT_SCRIPT = resolve(FOLDERS.ROOT, 'skills', 'self-review', 'scripts', 'brain-audit.ts');
const SELF_REVIEW = resolve(FOLDERS.ROOT, 'skills', 'self-review', 'SKILL.md');

const ROW = z.object({ key: z.string(), hash: z.string().default('') });
const LINE = ROW.extend({ file: z.string(), line: z.number(), text: z.string() });

// The parts of brain-audit.ts's output a tidy card can come from: the rows the machine can settle or one answer can.
const AUDIT = z.object({
  tasks: z.object({
    stale: z.array(ROW.extend({ id: z.string(), title: z.string(), updated: z.string(), dormant: z.boolean() }))
  }),
  surfaces: z.object({ broken: z.array(ROW.extend({ title: z.string(), pinnedIn: z.string() })) }),
  quality: z.object({
    closedRefs: z.array(LINE.extend({ ids: z.array(z.string()) })),
    duplicates: z.array(LINE.extend({ with: z.object({ file: z.string(), line: z.number() }) })),
    heartbeatNoise: z.array(LINE)
  })
});

const where = (row: { file: string; line: number }): string => `${row.file}:${row.line}`;

/**
 * A proposal source key for an audit key, which may hold spaces or a link: lowercased, with anything else made a dash.
 */
export const tidySource = (key: string): string =>
  `tidy:${key.toLowerCase().replace(/[^a-z0-9:._/#@-]+/g, '-')}`.slice(0, LIMITS.source);

const card = (row: { key: string; hash: string }, title: string, trigger: string, quote = ''): ProposalInput => ({
  source: tidySource(row.key),
  title: truncate(title, LIMITS.title),
  trigger: truncate(trigger, LIMITS.trigger),
  quote: truncate(quote, LIMITS.quote),
  detail: 'Checks the item on the machine, asks you one question with a recommendation, and applies your answer.',
  reach: 'Edits only the brain line, pin or task it names, after your answer.',
  estimate: '5m',
  due: '',
  folder: FOLDERS.HOME,
  prompt: [
    `Read ${SELF_REVIEW}, then run its tidy playbook on one item from the brain audit: key \`${row.key}\`, hash \`${row.hash}\`.`,
    `What the audit saw: ${trigger}.${quote ? ` The line: "${quote}"` : ''}`,
    'Verify it on the machine, ask me one question with your recommendation first, apply my answer, record it, and stop.'
  ].join('\n\n')
});

/**
 * Every row worth one card, worst first: what is wrong, then what is said twice, then noise, then old work.
 */
const cardsOf = (audit: z.infer<typeof AUDIT>): ProposalInput[] => [
  ...audit.quality.closedRefs.map((row) =>
    card(
      row,
      'Fix a loaded line about finished work',
      `${where(row)} speaks of ${row.ids.join(', ')} as live; ${row.ids.length > 1 ? 'they are' : 'it is'} closed`,
      row.text
    )
  ),
  ...audit.surfaces.broken.map((row) =>
    card(row, 'Fix or remove a broken pin', `"${row.title}" in ${row.pinnedIn} points at a missing file`)
  ),
  ...audit.quality.duplicates.map((row) =>
    card(row, 'Cut a line said twice', `${where(row)} repeats ${where(row.with)}`, row.text)
  ),
  ...audit.quality.heartbeatNoise.map((row) =>
    card(row, 'Delete a heartbeat report from memory', `${where(row)} reports what a heartbeat run found`, row.text)
  ),
  ...audit.tasks.stale
    .filter((row) => row.dormant)
    .map((row) => card(row, `Close, park or keep ${row.id}`, `"${row.title}" untouched since ${row.updated}`))
];

const tidyCards = (proposals: readonly Proposal[]): Proposal[] => proposals.filter((proposal) => proposal.source.startsWith('tidy:'));

// None is offered while one waits, put off with Later included.
const tidyWaits = (proposals: readonly Proposal[]): boolean => tidyCards(proposals).some((proposal) => proposal.state === 'waiting');

/**
 * The one tidy card to offer, or null: none while one waits, and never an item the operator already started or
 * dismissed while the proposals ledger remembers it, nor a task that has a card waiting. A retired card can come back.
 * The audit only runs when a card could be offered.
 */
export const pickTidy = (proposals: readonly Proposal[], audit: () => unknown): ProposalInput | null => {
  const tidy = tidyCards(proposals);
  if (tidyWaits(proposals)) {
    return null;
  }
  const parsed = AUDIT.safeParse(audit());
  if (!parsed.success) {
    return null;
  }
  const decided = new Set(tidy.filter((proposal) => proposal.state !== 'retired').map((proposal) => proposal.source));
  const inInbox = new Set(proposals.filter(({ state }) => state === 'waiting').map(({ source }) => taskIdOf(source)).filter(Boolean));
  return cardsOf(parsed.data).find(({ source }) => !decided.has(source) && !inInbox.has(taskIdOf(source))) ?? null;
};

/**
 * The home's brain audit, as the self-review skill reads it; null when it can't run.
 */
const readAudit = (): unknown => {
  const run = Bun.spawnSync([process.execPath, ...bunFlags(), AUDIT_SCRIPT, '--home', FOLDERS.HOME], {
    timeout: 30_000
  });
  if (run.exitCode !== 0) {
    return null;
  }
  try {
    return JSON.parse(run.stdout.toString());
  } catch {
    return null;
  }
};

/**
 * The brain's own card, after a refresh: the one tidy-up the brain audit picks, written by code under the \`brain\`
 * badge. A full sync gone stale is the `sync-due` check's card.
 */
export const addBrainCards = (now: Date, audit: () => unknown = readAudit): { readonly added: readonly string[] } => {
  // The audit is a subprocess of up to 30 seconds, so it runs before the deck's lease; the pick rechecks the deck inside.
  const found = tidyWaits(readProposalLedger().proposals) ? null : audit();
  const result = updateProposals((ledger) => {
    const tidy = pickTidy(ledger.proposals, () => found);
    const added = addProposals(ledger, tidy ? [tidy] : [], now, 'brain');
    return { next: added.added.length ? added.ledger : ledger, result: added };
  });
  return { added: result.added.map(({ title }) => title) };
};
