import { redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { MESSAGE_CHOICES } from '@/messages/choices';
import { runMessagesCommand } from '@/messages/command';
import { runResponsibilityCommand } from '@/responsibilities/command';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { ACTION_STATUS, recordActivity } from '@/shared/activity';
import { env } from '@/shared/env';
import { createInterface } from 'node:readline';
import { claimConsole, releaseConsole } from './console-claim';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKSPACE = /^--workspace=([A-Za-z0-9-]{1,64})$/;
const EXACT = '--exact';
const JOB_VERBS = ['run', 'pause', 'resume'] as const;

/** A line the console runs, as the CLI's arguments; anything else is refused, so no line ever reaches a shell. */
export type ConsoleLine =
  | { readonly kind: 'messages'; readonly args: readonly string[] }
  | { readonly kind: 'responsibility'; readonly verb: (typeof JOB_VERBS)[number]; readonly name: string }
  | { readonly kind: 'refused' };

const REFUSED: ConsoleLine = { kind: 'refused' };

// `messages decide <choice> <id> [--workspace=<id>]`, the workspace for Start alone.
const messagesLine = (rest: readonly string[]): ConsoleLine => {
  const [word, id, place, ...extra] = rest;
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  const workspace = place === undefined ? null : (WORKSPACE.exec(place)?.[1] ?? undefined);
  if (
    !choice ||
    !id ||
    !ID.test(id) ||
    extra.length > 0 ||
    workspace === undefined ||
    (workspace !== null && choice !== 'start')
  ) {
    return REFUSED;
  }
  return { kind: 'messages', args: [choice, id, ...(workspace ? [`--workspace=${workspace}`] : [])] };
};

// `responsibility <run|pause|resume> <name> [--exact]`: the name is always matched exactly.
const responsibilityLine = (verb: string | undefined, rest: readonly string[]): ConsoleLine => {
  const job = JOB_VERBS.find((known) => known === verb);
  const [name, ...extra] = rest;
  const tail = extra.every((arg) => arg === EXACT) && extra.length <= 1;
  return job && name && NAME_PATTERN.test(name) && tail ? { kind: 'responsibility', verb: job, name } : REFUSED;
};

/** The console's grammar: the sidebar's six actions and nothing else. */
export const parseLine = (line: string): ConsoleLine => {
  const [group, verb, ...rest] = line.trim().split(/\s+/);
  if (group === 'messages' && verb === 'decide') {
    return messagesLine(rest);
  }
  return group === 'responsibility' ? responsibilityLine(verb, rest) : REFUSED;
};

/** Runs one line the way the CLI would, its outcome printed and recorded by the verb itself. */
export const runLine = async (line: string): Promise<void> => {
  const parsed = parseLine(line);
  if (parsed.kind === 'messages') {
    runMessagesCommand('decide', parsed.args);
    return;
  }
  if (parsed.kind === 'responsibility') {
    await runResponsibilityCommand(parsed.verb, [parsed.name, EXACT]);
    return;
  }
  const refused =
    "Refused a line the console doesn't run; it runs only the sidebar's Start, Later, Dismiss, Run, Pause and Resume.";
  console.error(refused);
  recordActivity({ verb: 'console', target: '', status: ACTION_STATUS.failed, line: refused });
};

/**
 * `cmux console`: the tab the cmux sidebar types its actions into, so a tap never lands in a chat's prompt. It reads one
 * line at a time and runs only the sidebar's actions; each outcome prints here and reaches the sidebar through the
 * activity it records. Returns the exit code.
 */
export const runConsole = async (): Promise<number> => {
  const surfaceId = env('CMUX_SURFACE_ID');
  const workspaceId = env('CMUX_WORKSPACE_ID');
  if (surfaceId && workspaceId) {
    const owner = claimConsole({ surfaceId, workspaceId });
    if (owner !== null) {
      const skipped = `Skipped: this home's console is already open (process ${owner}); tap again and it runs there.`;
      console.error(skipped);
      recordActivity({ verb: 'console', target: '', status: ACTION_STATUS.failed, line: skipped });
      return 0;
    }
    redrawHome(FOLDERS.HOME);
  } else {
    console.log("Not in a cmux tab, so the sidebar can't find this console; it still runs the lines typed here.");
  }
  const stop = (): never => {
    releaseConsole();
    redrawHome(FOLDERS.HOME);
    process.exit(0);
  };
  ['SIGHUP', 'SIGINT', 'SIGTERM'].forEach((signal) => process.on(signal, stop));
  console.log(
    "This tab runs the sidebar's Start, Later, Dismiss, Run, Pause and Resume, so they never land in a chat. Close it any time."
  );
  // One at a time, in order, as each arrives: a tap made while another runs waits its turn in the input.
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim()) {
      await runLine(line);
    }
  }
  return stop();
};
