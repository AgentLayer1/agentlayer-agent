import { FOLDERS, homeLauncher } from '@/config';
import { DAY_MS } from '@/shared/date';
import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { shellQuoted } from '@/shared/shell-quote';
import { readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export interface StartInput {
  home: string;
  /** The first message of the session. */
  prompt: string;
  launcher: ReturnType<typeof homeLauncher>;
  /** What the session is about, for a workstation that names its tabs. */
  title: string;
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

// A started session reads its prompt as it opens; a day later the file has done its job.
const PROMPT_KEEP_MS = DAY_MS;

const writePromptFile = ({ id, prompt }: { id: string; prompt: string }, now: Date): string => {
  const dir = FOLDERS.PROMPTS;
  mkdirSync(dir, { recursive: true });
  readdirSync(dir)
    .map((name) => resolve(dir, name))
    .filter((path) => now.getTime() - statSync(path).mtimeMs > PROMPT_KEEP_MS)
    .forEach((path) => rmSync(path, { force: true }));
  const path = resolve(dir, `${id}.prompt`);
  writeFileSync(path, prompt);
  return path;
};

/**
 * The line that starts the session by hand. The paths are quoted, so nothing in them runs as shell, and `--` ends the
 * options, so a prompt that starts with `-` is read as the prompt, never as a flag.
 */
const manualStart = ({ home, launcher }: StartInput, promptFile: string): string =>
  `cd ${shellQuoted(home)} && ${launcher} -- "$(cat ${shellQuoted(promptFile)})"`;

/** The launcher that can open a session from here; none when a Start is the operator's to run by hand. */
export const launcherFor = ({ adapters, env }: StartContext): SessionLauncher | undefined => adapters.find((adapter) => adapter.isHere(env));

/**
 * Opens a session on the prompt through `launcher`, saying where; with none, the one-line command that starts it by hand,
 * its prompt in a file.
 */
export const startPrompt = (
  item: { id: string; prompt: string; title: string },
  { home, now }: StartContext,
  launcher: SessionLauncher | undefined
): { where: string } | { manual: string } | { error: string } => {
  try {
    const input: StartInput = { home, prompt: item.prompt, launcher: homeLauncher(home), title: item.title };
    return launcher ? { where: launcher.start(input) } : { manual: manualStart(input, writePromptFile(item, now)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};
