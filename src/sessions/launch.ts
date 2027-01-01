import { FOLDERS, homeLauncher } from '@/config';
import { chosenHost } from '@/hosts/chosen';
import type { StartCommand } from '@/hosts/contract';
import { DAY_MS } from '@/shared/date';
import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { shellQuoted } from '@/shared/shell-quote';
import { messageOf } from '@/shared/utils';
import { randomUUID } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export interface StartInput {
  home: string;
  /** The first message of the session. */
  prompt: string;
  /** What starts the session in the home's terminal, before its first message. */
  launcher: StartCommand;
  /** What the session is about, for a workstation that names its tabs. */
  title: string;
  /** The Claude Code session to open again on the prompt, in place of a new one. */
  resume?: string;
}

/** Something that can open a session. */
export interface SessionLauncher {
  /** Whether it can be reached from here, read from the environment the process inherited. */
  isHere: (env: Readonly<Record<string, string | undefined>>) => boolean;
  /** Opens a session running the prompt, and says where it opened. */
  start: (input: StartInput) => string;
}

export interface StartContext {
  home: string;
  adapters: readonly SessionLauncher[];
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
}

/** What a session opens on. */
export interface Opening {
  id: string;
  title: string;
  prompt: string;
  /** Code wrote every word of the prompt; absent for a card's, which a model or an outsider may have. */
  isOurs?: true;
}

// A started session reads its prompt as it opens; a day later the file has done its job.
const PROMPT_KEEP_MS = DAY_MS;

const writePromptFile = (name: string, prompt: string, now: Date): string => {
  const dir = FOLDERS.PROMPTS;
  mkdirSync(dir, { recursive: true });
  readdirSync(dir)
    .map((file) => resolve(dir, file))
    .filter((path) => now.getTime() - statSync(path).mtimeMs > PROMPT_KEEP_MS)
    .forEach((path) => rmSync(path, { force: true }));
  const path = resolve(dir, `${name}.prompt`);
  writeFileSync(path, prompt);
  return path;
};

/** What a session whose host would act on a card's own words is told: a line of ours, naming the file that holds them. */
export const takeUp = (path: string): string =>
  `Take up the inbox item in '${path}'. Read all of it first, then do what it says.`;

/** The launcher that can open a session from here; none when a Start is the operator's to run by hand. */
export const launcherFor = ({ adapters, env }: StartContext): SessionLauncher | undefined => adapters.find((adapter) => adapter.isHere(env));

/**
 * Opens a session on the prompt through `launcher`, in the host the operator chose, saying where; with none, the
 * one-line command that starts it by hand. A host that could read a card's words as a command of its own never gets them
 * as its first message: it gets a line written here, naming the file that holds them.
 */
export const startPrompt = (
  { id, title, prompt, isOurs }: Opening,
  { home, now }: StartContext,
  launcher: SessionLauncher | undefined
): { where: string } | { manual: string } | { error: string } => {
  try {
    const { session } = chosenHost(home);
    const problem = session.notReady(home);
    if (problem) {
      return { error: problem };
    }
    // A name of its own each time, so a second Start never changes what the first one reads.
    const message =
      isOurs || session.takesAnyText
        ? prompt
        : takeUp(writePromptFile(randomUUID(), prompt, now));
    const command = session.command(home);
    if (launcher) {
      return { where: launcher.start({ home, prompt: message, launcher: command, title }) };
    }
    // Card text goes through a file, so nothing in it meets the shell. `--` ends the options, so a message that starts
    // with `-` is never read as a flag.
    const isCardText = !isOurs && session.takesAnyText;
    const said = isCardText ? `"$(cat ${shellQuoted(writePromptFile(id, prompt, now))})"` : shellQuoted(message);
    return { manual: `cd ${shellQuoted(home)} && ${command} -- ${said}` };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * Opens a closed Claude Code session again through `launcher`, `prompt` its next message, saying where; with none, the
 * line that does it by hand, the message in it whole: a file would let a later answer, or an agent, change what this one
 * says. `id` is checked by the caller, since it goes on a command line.
 */
export const resumePrompt = (
  { id, title, prompt }: Omit<Opening, 'isOurs'>,
  { home }: StartContext,
  launcher: SessionLauncher | undefined
): { where: string } | { manual: string } | { error: string } => {
  try {
    const command = homeLauncher(home);
    return launcher
      ? { where: launcher.start({ home, prompt, launcher: command, title, resume: id }) }
      : { manual: `cd ${shellQuoted(home)} && ${command} --resume ${id} -- ${shellQuoted(prompt)}` };
  } catch (error) {
    return { error: messageOf(error) };
  }
};
