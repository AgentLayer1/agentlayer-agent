import { CLI_COMMAND } from '@/shared/naming';
import { agentFor, canScout, homeBrief, readPublic, scoutBrief } from './brief';
import { nowISO } from '@/shared/date';
import { notesProblem, readNotes, updateNotes, type NoteLedger } from './ledger';
import { FILES, FOLDERS } from '@/config';
import { flagOf } from '@/shared/utils';
import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { HOME_LENS_KEYS, LENS_KEYS, homeLensOf, webLensOf } from './lenses';
import { DAILY_CAP, lensRecord, notesOn, pickLens, roomToday, sentLately } from './rules';

const USAGE = [
  `Usage: ${CLI_COMMAND} notes <command>`,
  `  list [--json]    Today's notes, the room left, and the notes of the last two weeks`,
  `  brief [--json] [--workspaces=<json list>]   Hand out the next scouting run's lens (recorded as run), the agent it runs in, and that agent's whole task`,
  `  public           What the code keeps of knowledge/public.md, and each line it leaves out; hands out no run`
].join('\n');

const list = (args: readonly string[]): number => {
  const problem = notesProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const ledger = readNotes();
  const now = new Date();
  const today = notesOn(ledger, now);
  const room = roomToday(ledger, now);
  if (args.includes('--json')) {
    const recent = sentLately(ledger, now).map(({ id, at, source, lens, title, state }) => ({ id, at, source, lens, title, state }));
    console.log(JSON.stringify({ cap: DAILY_CAP, room, today: today.length, recent }));
    return 0;
  }
  const lines = today.map(({ id, title, state }) => `${id}  ${title}${state === 'waiting' ? '' : ` (${state})`}`);
  console.log([`${today.length} of ${DAILY_CAP} notes today · room for ${room}`, ...lines].join('\n'));
  return 0;
};

const workspacesOf = (args: readonly string[]): string[] => {
  try {
    const list: unknown = JSON.parse(flagOf(args, 'workspaces') ?? '[]');
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

// The home's own rules for notes, named relative to the home when the file is there.
const rulesFile = (): string => {
  const path = resolve(FOLDERS.SKILL_EXTENSIONS, 'notes.md');
  return existsSync(path) ? relative(FOLDERS.HOME, path) : '';
};

/** A scouting run's brief: the lens whose turn it is (recorded as run), the agent it runs in, and that agent's whole task. */
export interface NotesBrief {
  readonly lens: string;
  readonly agent: 'scout' | 'home-lens';
  readonly prompt: string;
}

const briefFrom = (ledger: NoteLedger, now: Date, workspaces: readonly string[]): NotesBrief => {
  const known = readPublic();
  const lens = pickLens(lensRecord(ledger), known && canScout(known.facts) ? LENS_KEYS : HOME_LENS_KEYS);
  const web = webLensOf(lens);
  const home = homeLensOf(lens);
  const prompt = web && known ? scoutBrief(known.facts, web, ledger, now) : home ? homeBrief(home, ledger, now, workspaces, rulesFile()) : '';
  return { lens, agent: agentFor(lens), prompt };
};

const withLensRun = (ledger: NoteLedger, lens: string, now: Date): NoteLedger => ({ ...ledger, ranAt: { ...ledger.ranAt, [lens]: nowISO(now) } });

/**
 * The next scouting run's brief, as `handOutBrief` gives it, without recording its lens: for a caller holding another
 * lock, which records it with `recordLens` once that lock is released.
 */
export const nextBrief = (now: Date, workspaces: readonly string[]): NotesBrief => briefFrom(readNotes(), now, workspaces);

/** Records `lens` as run at `now`, so the next brief picks another. */
export const recordLens = (lens: string, now: Date): void =>
  updateNotes((current) => ({ next: withLensRun(current, lens, now), result: undefined }));

/**
 * Hands out the next scouting run's brief: the scout for a web lens, the home lens agent otherwise. Its lens counts as
 * run whether or not it finds anything.
 */
export const handOutBrief = (now: Date, workspaces: readonly string[]): NotesBrief =>
  updateNotes((current) => {
    const brief = briefFrom(current, now, workspaces);
    return { next: withLensRun(current, brief.lens, now), result: brief };
  });

const brief = (args: readonly string[]): number => {
  const problem = notesProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  readPublic()?.refused.forEach(({ line, reason }) => console.error(`Left out of the public brief: "${line}" (${reason}).`));
  const { lens, agent, prompt } = handOutBrief(new Date(), workspacesOf(args));
  if (args.includes('--json')) {
    console.log(JSON.stringify({ lens, agent, prompt }));
    return 0;
  }
  console.log(prompt);
  return 0;
};

// The Notes walk's check before scouting is turned on. It hands out no run, so setting Notes up spends no lens's turn.
const publicCheck = (): number => {
  const known = readPublic();
  if (!known) {
    console.error(`No ${relative(FOLDERS.HOME, FILES.PUBLIC)} yet.`);
    return 1;
  }
  const kept = Object.entries(known.facts).map(([heading, items]) => `${items.length} ${heading}`);
  console.log(
    [
      `Kept: ${kept.join(', ')}.`,
      ...known.refused.map(({ line, reason }) => `Left out: "${line}" (${reason}).`),
      ...(canScout(known.facts) ? [] : ['No name, site or topic is left for the scout to search with, so only the home lenses will run.'])
    ].join('\n')
  );
  return 0;
};

/**
 * `notes …`: the CLI over the notes core. Returns the process exit code.
 */
export const runNotesCommand = (command: string | undefined, args: readonly string[]): number => {
  if (command === 'list') {
    return list(args);
  }
  if (command === 'brief') {
    return brief(args);
  }
  if (command === 'public') {
    return publicCheck();
  }
  console.error(USAGE);
  return 1;
};
