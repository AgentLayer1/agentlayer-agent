import type { WorkstationPlace } from '../../mods/workstations/contract';
import { FOLDERS, homeLauncher } from '@/config';
import { DAY_MS } from '@/shared/date';
import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { shellQuoted } from '@/shared/shell-quote';
import { readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Where a session lives, in the terms of the workstation that can reach it again: the workspace a new session opens
 * in, and the surface (tab or pane) the session itself runs in, each absent where the workstation finds its own.
 */
export type SessionPlace = Pick<WorkstationPlace, 'adapter'> & Partial<WorkstationPlace>;

export type Launcher = ReturnType<typeof homeLauncher>;

/**
 * The shell line that starts the launcher on a prompt file's text. The path is quoted, so nothing in it runs as shell,
 * and `--` ends the options, so a prompt that starts with `-` is read as the prompt, never as a flag.
 */
export const promptLaunch = (launcher: Launcher, promptPath: string): string =>
  `${launcher} -- "$(cat ${shellQuoted(promptPath)})"`;

export interface StartInput {
  home: string;
  /**
   * Absolute path of the file holding the prompt the new session runs.
   */
  promptFile: string;
  /** The prompt itself, for a workstation that takes it without reading the home. */
  prompt: string;
  launcher: Launcher;
  /** What the session is about, for a workstation that names its tabs. */
  title: string;
}

/**
 * Something that can find this session and open another beside it: a workspace app, a terminal multiplexer.
 */
export interface SessionLauncher {
  name: string;
  /**
   * The current process's place when this launcher can reach it, read from the environment the process inherited.
   */
  locate: (env: Readonly<Record<string, string | undefined>>) => SessionPlace | null;
  /**
   * Opens a session running the prompt beside `place`, the one `locate` returned, and says where it opened.
   */
  start: (input: StartInput, place: SessionPlace) => string;
}

export interface StartContext {
  home: string;
  adapters: readonly SessionLauncher[];
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  /**
   * The workspace a Start opens in, when the surface picked one; else beside the session that asked.
   */
  workspace?: string;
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

const manualStart = ({ home, promptFile, launcher }: StartInput): string =>
  `cd ${shellQuoted(home)} && ${promptLaunch(launcher, promptFile)}`;

/**
 * A launcher that can reach this session, and the place a Start opens at.
 */
export interface Located {
  adapter: SessionLauncher;
  place: SessionPlace;
}

/**
 * The first launcher that can reach this session, at its place or in the workspace the context names; none when no
 * launcher reaches it, and a Start is the operator's to run by hand.
 */
export const locateLauncher = (context: StartContext): Located | undefined => {
  const [found] = context.adapters.flatMap((adapter): Located[] => {
    const place = adapter.locate(context.env);
    return place ? [{ adapter, place }] : [];
  });
  return found && context.workspace ? { ...found, place: { ...found.place, workspaceId: context.workspace } } : found;
};

/**
 * Writes the prompt's file and opens a session on it through the launcher `locateLauncher` found, saying where; with
 * none, the one-line command that starts it by hand.
 */
export const startPrompt = (
  item: { id: string; prompt: string; title: string },
  context: StartContext,
  located: Located | undefined
): { where: string } | { manual: string } | { error: string } => {
  try {
    const input: StartInput = {
      home: context.home,
      promptFile: writePromptFile(item, context.now),
      prompt: item.prompt,
      launcher: homeLauncher(context.home),
      title: item.title
    };
    return located ? { where: located.adapter.start(input, located.place) } : { manual: manualStart(input) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};
