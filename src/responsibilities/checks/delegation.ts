import { FILES, FOLDERS } from '@/config';
import { readProposalLedger, type ProposalLedger } from '@/proposals/ledger';
import { DOES } from '@/proposals/question';
import { answeredCards, exchange, type ProposalInput } from '@/proposals/rules';
import { isoMs } from '@/shared/date';
import { SHIPPED_RULES } from '@/responsibilities/delegation';
import { oneLine } from '@/sessions/info';
import { existsSync } from 'node:fs';
import type { CheckResult } from './run';

// This many yeses running, with no other answer between them, is a habit worth a rule.
const IN_A_ROW = 5;
const PREFIX = 'delegation:';

const WHAT: Readonly<Record<string, string>> = {
  [DOES.note]: 'noting it',
  [DOES.close]: 'closing the task',
  [DOES.again]: 'asking again later'
};

type Answered = ReturnType<typeof answeredCards>[number];

const habitOf = ({ responsibility, question: { options, pick = 0 } }: Answered): string => `${responsibility}:${options[pick - 1]?.does ?? ''}`;

// No rule lets a job open a session, so advice to open one is never a habit to grant.
const opensSession = ({ question: { options, pick = 0 } }: Answered): boolean => options[pick - 1]?.does === DOES.session;

const cardFor = (habit: string, cards: readonly Answered[]): ProposalInput => {
  const [job = '', does = ''] = habit.split(':');
  const list = cards.map(({ title, answer }) => `- ${exchange(title, answer)}`).join('\n');
  return {
    source: `${PREFIX}${habit}`,
    title: `Should ${job} stop asking you about this?`,
    trigger: `You took its advice ${IN_A_ROW} times running, each ${WHAT[does] ?? 'the same way'}`,
    quote: '',
    detail: oneLine(cards.map(({ title }) => title).join(' · '), 400),
    reach: 'Shows you the one line to add to your rules, and writes it only after your yes.',
    estimate: '5m',
    due: '',
    folder: FOLDERS.HOME,
    prompt: [
      `The operator took the recommended answer on each of the last ${IN_A_ROW} questions the job \`${job}\` asked:`,
      list,
      `Work out what these have in common, and propose one narrow line for the "On its own" list in ${FILES.DELEGATION}${existsSync(FILES.DELEGATION) ? '' : ` (it doesn't exist yet: start it as a copy of ${SHIPPED_RULES})`}.`,
      'Never one that lets anything reach another person, money, production or an authority, and say so if these can\'t be covered without that. Say what the line would have decided for each of them, and one case it must not cover. Show the exact change, ask, and write it only after a yes. Change no other file, and say what, if anything, the job\'s own tools still keep it from doing.'
    ].join('\n\n'),
    question: {
      options: [
        { label: 'Yes, show me the rule', does: DOES.session },
        { label: 'No, keep asking', does: DOES.note }
      ],
      pick: 1
    }
  };
};

/**
 * The habits in the operator's answers: for each job and what its advice would do, the last five answers, when all five
 * took the advice. One already asked about waits for five new ones. A question a session left is not a job's to decide.
 */
export const habits = (ledger: ProposalLedger): ProposalInput[] => {
  const answered = answeredCards(ledger).filter((card) => card.responsibility && !card.source.startsWith(PREFIX) && !opensSession(card));
  return [...new Set(answered.map(habitOf))].flatMap((habit) => {
    const decided = ledger.proposals.filter(({ source, state }) => source === `${PREFIX}${habit}` && ['answered', 'started', 'dismissed', 'expired'].includes(state));
    const asked = Math.max(0, ...decided.map(({ decidedAt }) => isoMs(decidedAt)));
    const run = answered.filter((card) => habitOf(card) === habit && isoMs(card.answer.at) > asked).slice(0, IN_A_ROW);
    return run.length === IN_A_ROW && run.every(({ question, answer }) => answer.pick === question.pick) ? [cardFor(habit, run)] : [];
  });
};

export const checkDelegation = async (): Promise<CheckResult> => {
  const post = habits(readProposalLedger());
  return { note: post.length ? `${post.length} worth a rule` : `no job's advice was taken ${IN_A_ROW} times running`, post, looked: true };
};
