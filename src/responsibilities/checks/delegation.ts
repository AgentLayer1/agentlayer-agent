import { FILES, FOLDERS } from '@/config';
import { readProposalLedger, type Proposal, type ProposalLedger } from '@/proposals/ledger';
import { DOES } from '@/proposals/question';
import type { ProposalInput } from '@/proposals/rules';
import { isoMs } from '@/shared/date';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CheckResult } from './run';

// This many yeses running, with no other answer between them, is a habit worth a rule.
const IN_A_ROW = 5;
const PREFIX = 'delegation:';

const WHAT: Readonly<Record<string, string>> = { [DOES.note]: 'noting it', [DOES.close]: 'closing the task' };

const kindOf = ({ responsibility, options = [], pick = 0 }: Proposal): string => `${responsibility}:${options[pick - 1]?.does ?? ''}`;

const cardFor = (kind: string, cards: readonly Proposal[]): ProposalInput => {
  const [job = '', does = ''] = kind.split(':');
  const own = resolve(FOLDERS.HOME, 'extensions', 'delegation.md');
  const shipped = resolve(FOLDERS.ROOT, 'src', 'responsibilities', 'delegation.md');
  const list = cards.map(({ title, answer = '' }) => `- ${title} → ${answer}`).join('\n');
  return {
    source: `${PREFIX}${kind}`,
    title: `Should ${job} stop asking you about this?`,
    trigger: `You took its advice ${IN_A_ROW} times running, each ${WHAT[does] ?? 'the same way'}`,
    quote: '',
    detail: cut(cards.map(({ title }) => title).join(' · ')),
    reach: 'Shows you the one line to add to your rules, and writes it only after your yes.',
    estimate: '5m',
    due: '',
    folder: FOLDERS.HOME,
    prompt: [
      `The operator took the recommended answer on each of the last ${IN_A_ROW} questions the job \`${job}\` asked:`,
      list,
      `Work out what these have in common, and propose one narrow line for the "On its own" list in ${own}${existsSync(FILES.DELEGATION) ? '' : ` (it doesn't exist yet: start it as a copy of ${shipped})`}.`,
      'Never one that lets anything reach another person, money, production or an authority, and say so if these can\'t be covered without that. Say what the line would have decided for each of them, and one case it must not cover. Show the exact change, ask, and write it only after a yes. Change no other file, and say what, if anything, the job\'s own tools still keep it from doing.'
    ].join('\n\n'),
    options: [
      { label: 'Yes, show me the rule', does: DOES.session },
      { label: 'No, keep asking', does: DOES.note }
    ],
    pick: 1
  };
};

const cut = (text: string): string => (text.length > 400 ? `${text.slice(0, 399)}…` : text);

/**
 * The habits in the operator's answers: for each job and what its advice would do, the last five answers, when all five
 * took the advice. One already asked about waits for five new ones. A question a session left is not a job's to decide.
 */
export const habits = ({ proposals }: ProposalLedger): ProposalInput[] => {
  const answered = proposals
    .filter(({ state, options, responsibility, source, session }) => state === 'answered' && options && responsibility && !session && !source.startsWith(PREFIX))
    .toSorted((first, second) => isoMs(second.decidedAt) - isoMs(first.decidedAt));
  return [...new Set(answered.map(kindOf))].flatMap((kind) => {
    const decided = proposals.filter(({ source, state }) => source === `${PREFIX}${kind}` && ['answered', 'started', 'dismissed'].includes(state));
    const asked = Math.max(0, ...decided.map(({ decidedAt }) => isoMs(decidedAt)));
    const run = answered.filter((card) => kindOf(card) === kind && isoMs(card.decidedAt) > asked).slice(0, IN_A_ROW);
    return run.length === IN_A_ROW && run.every(({ picked, pick }) => picked === pick) ? [cardFor(kind, run)] : [];
  });
};

export const checkDelegation = async (): Promise<CheckResult> => {
  const post = habits(readProposalLedger());
  return { note: post.length ? `${post.length} worth a rule` : `no job's advice was taken ${IN_A_ROW} times running`, post, looked: true };
};
