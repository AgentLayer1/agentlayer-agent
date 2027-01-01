import { LAUNCHERS } from '@/workstations/registry';
import { redrawHome } from '@/workstations/sidebar/feed';
import { FOLDERS } from '@/config';
import { noteMessages } from '@/notes/kind';
import { answerCard } from '@/proposals/answer';
import { proposalMessages } from '@/proposals/kind';
import type { Reply } from '@/proposals/question';
import { askedLast, type AskedLast } from '@/sessions/deliver';
import type { SessionLauncher, StartContext } from '@/sessions/launch';
import { ACTION_STATUS, reportAction, type ActionResult } from '@/shared/activity';
import { CLI_COMMAND } from '@/shared/naming';
import { MESSAGE_CHOICES, type MessageChoice } from './choices';
import { decideMessage, joinedBy, type Joined } from './decide';

const USAGE = [
  `Usage: ${CLI_COMMAND} messages <command>`,
  `  decide <${MESSAGE_CHOICES.join('|')}> <id>…  Open a session on a proposal or a note, or one on several together (outside the Mac app, print the command that opens it), put it off until morning, or drop it`,
  '  answer <id> <number | --text=…>  Answer the question a card asks, with one of its options or in your own words'
].join('\n');

/**
 * Decides one message by id, whichever ledger holds it, and how it went: what a sidebar click runs. A ledger that
 * won't read fails the decision with its file named, never "nothing waits"; the notes are read only for an id no
 * proposal holds.
 */
const decideOne = (choice: MessageChoice, id: string, context: StartContext, others: readonly Joined[] = []): ActionResult =>
  decideMessage(proposalMessages, id, choice, context, others) ??
  decideMessage(noteMessages, id, choice, context, others) ?? {
    status: ACTION_STATUS.unchanged,
    line: `Nothing waits with the id ${id}.`
  };

/**
 * Decides the messages a surface showed as one item: Start opens one session on the first still waiting and takes the
 * rest along; Later and Dismiss fall on each.
 */
export const decideByIds = (
  choice: MessageChoice,
  ids: readonly string[],
  adapters: readonly SessionLauncher[] = LAUNCHERS
): ActionResult => {
  const context: StartContext = {
    home: FOLDERS.HOME,
    adapters,
    env: process.env,
    now: new Date()
  };
  if (choice === 'start') {
    const joined = (id: string): Joined[] => [...joinedBy(proposalMessages, id, context.now), ...joinedBy(noteMessages, id, context.now)];
    const lead = ids.find((id) => joined(id).length) ?? ids[0] ?? '';
    return decideOne(choice, lead, context, ids.filter((id) => id !== lead).flatMap(joined));
  }
  const results = ids.map((id) => decideOne(choice, id, context));
  const status = [ACTION_STATUS.failed, ACTION_STATUS.applied].find((each) => results.some((result) => result.status === each));
  return { status: status ?? ACTION_STATUS.unchanged, line: results.map(({ line }) => line).join(' ') };
};

/** Answers the question a card asks: what a sidebar's answer runs. */
export const answerById = (id: string, reply: Reply, adapters: readonly SessionLauncher[] = LAUNCHERS, asked: AskedLast = askedLast): ActionResult =>
  answerCard(id, reply, { home: FOLDERS.HOME, adapters, env: process.env, now: new Date(), asked });

const replyIn = (args: readonly string[], number: string | undefined): Reply | null => {
  const text = args.find((arg) => arg.startsWith('--text='))?.slice('--text='.length);
  return text !== undefined ? { text } : number && /^[1-9]$/.test(number) ? { pick: Number(number) } : null;
};

/**
 * `messages …`: what the agent surfaced on its own, proposals and notes alike, decided by id whichever ledger holds it.
 * Returns the process exit code.
 */
export const runMessagesCommand = (command: string | undefined, args: readonly string[]): number => {
  const [word, ...ids] = args.filter((arg) => !arg.startsWith('--'));
  const reply = command === 'answer' && word ? replyIn(args, ids[0]) : null;
  if (word && reply) {
    const answered = reportAction(answerById(word, reply));
    redrawHome(FOLDERS.HOME);
    return answered;
  }
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  if (command !== 'decide' || !choice || !ids.length) {
    console.error(USAGE);
    return 1;
  }
  const code = reportAction(decideByIds(choice, ids));
  redrawHome(FOLDERS.HOME);
  return code;
};
