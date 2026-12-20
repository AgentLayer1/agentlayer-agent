import { LAUNCHERS, redrawHome } from '@/workstations/registry';
import { FOLDERS } from '@/config';
import { noteMessages } from '@/notes/kind';
import { proposalMessages } from '@/proposals/kind';
import type { StartContext } from '@/sessions/launch';
import { ACTION_STATUS, reportAction, type ActionResult } from '@/shared/activity';
import { CLI_COMMAND } from '@/shared/naming';
import { flagOf } from '@/shared/utils';
import { MESSAGE_CHOICES, type MessageChoice } from './choices';
import { decideMessage } from './decide';

const USAGE = [
  `Usage: ${CLI_COMMAND} messages <command>`,
  `  decide <${MESSAGE_CHOICES.join('|')}> <id> [--workspace=<id>]  Open a session on a proposal or a note (in that workspace when named; where no workstation can open one, print the command that opens it), put it off until morning, or drop it`
].join('\n');

/**
 * Decides one message by id, whichever ledger holds it, and how it went: what the sidebar's console runs. A ledger that
 * won't read fails the decision with its file named, never "nothing waits"; the notes are read only for an id no
 * proposal holds.
 */
export const decideById = (choice: MessageChoice, id: string, workspace?: string): ActionResult => {
  const context: StartContext = {
    home: FOLDERS.HOME,
    adapters: LAUNCHERS,
    env: process.env,
    now: new Date(),
    ...(workspace ? { workspace } : {})
  };
  return (
    decideMessage(proposalMessages, id, choice, context) ??
    decideMessage(noteMessages, id, choice, context) ?? {
      status: ACTION_STATUS.unchanged,
      line: `Nothing waits with the id ${id}.`
    }
  );
};

/**
 * `messages …`: what the agent surfaced on its own, proposals and notes alike, decided by id whichever ledger holds it.
 * Returns the process exit code.
 */
export const runMessagesCommand = (command: string | undefined, args: readonly string[]): number => {
  const [word, id] = args.filter((arg) => !arg.startsWith('--'));
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  if (command !== 'decide' || !choice || !id) {
    console.error(USAGE);
    return 1;
  }
  const code = reportAction(choice, id, decideById(choice, id, flagOf(args, 'workspace')));
  redrawHome(FOLDERS.HOME);
  return code;
};
