import { LAUNCHERS, redrawHome } from '@/workstations/registry';
import { FOLDERS } from '@/config';
import { noteMessages } from '@/notes/kind';
import { proposalMessages } from '@/proposals/kind';
import type { SessionLauncher, StartContext } from '@/sessions/launch';
import { ACTION_STATUS, reportAction, type ActionResult } from '@/shared/activity';
import { CLI_COMMAND } from '@/shared/naming';
import { flagOf } from '@/shared/utils';
import { MESSAGE_CHOICES, type MessageChoice } from './choices';
import { decideMessage, joinedBy, type Joined } from './decide';

const USAGE = [
  `Usage: ${CLI_COMMAND} messages <command>`,
  `  decide <${MESSAGE_CHOICES.join('|')}> <id>… [--workspace=<id>]  Open a session on a proposal or a note, or one on several together (in that workspace when named; where no workstation can open one, print the command that opens it), put it off until morning, or drop it`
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
  workspace?: string,
  adapters: readonly SessionLauncher[] = LAUNCHERS
): ActionResult => {
  const context: StartContext = {
    home: FOLDERS.HOME,
    adapters,
    env: process.env,
    now: new Date(),
    ...(workspace ? { workspace } : {})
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

/**
 * `messages …`: what the agent surfaced on its own, proposals and notes alike, decided by id whichever ledger holds it.
 * Returns the process exit code.
 */
export const runMessagesCommand = (command: string | undefined, args: readonly string[]): number => {
  const [word, ...ids] = args.filter((arg) => !arg.startsWith('--'));
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  if (command !== 'decide' || !choice || !ids.length) {
    console.error(USAGE);
    return 1;
  }
  const code = reportAction(decideByIds(choice, ids, flagOf(args, 'workspace')));
  redrawHome(FOLDERS.HOME);
  return code;
};
