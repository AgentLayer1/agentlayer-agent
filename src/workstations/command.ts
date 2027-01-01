import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { FOLDERS } from '@/config';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { CLI_COMMAND } from '@/shared/naming';
import type { Workstation } from '@/workstations/contract';
import { LAUNCHERS, workstationHere } from '@/workstations/registry';
import { redrawHome } from '@/workstations/sidebar/feed';
import { fileIn, folderIn, parseLine, type ClickLine } from '@/workstations/sidebar/clicks';
import { sidebarPageFor } from '@/workstations/sidebar/page';

const FEED_FAILED = 'The sidebar’s data couldn’t be written; the reason is in the plugin log.';
const USAGE = `Usage: ${CLI_COMMAND} workstations sidebar <refresh|page|act <line>>`;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const sidebarData = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), 'utf8'));
  } catch {
    return null;
  }
};

// A listed folder is revealed in Finder, never opened: an app bundle is a folder too, and `open` would launch it outside
// the sandbox. A file in the home is the workstation's to open, which shows documents only: `open` would run a script.
const openTarget = (href: string, station: Pick<Workstation, 'openFile'> | undefined): ActionResult => {
  const folder = folderIn(href, sidebarData());
  if (folder && statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    return Bun.spawnSync(['/usr/bin/open', '-R', folder]).exitCode === 0
      ? { status: ACTION_STATUS.applied, line: `Showed ${basename(folder)} in Finder.` }
      : { status: ACTION_STATUS.failed, line: `Finder didn’t show ${basename(folder)}.` };
  }
  const file = fileIn(href, FOLDERS.HOME);
  if (!file || !station?.openFile) {
    return { status: ACTION_STATUS.failed, line: 'Refused: not one of this agent’s folders, or a file with nothing here to show it.' };
  }
  try {
    station.openFile(FOLDERS.HOME, file);
    return { status: ACTION_STATUS.applied, line: `Opened ${basename(file)}.` };
  } catch (error) {
    return { status: ACTION_STATUS.failed, line: `${basename(file)} didn’t open: ${reasonOf(error)}` };
  }
};

// What a click runs loads only when one does, so the sidebar's other verbs start without it.
const runOf = (click: Exclude<ClickLine, { kind: 'refused' | 'open' }>): (() => Promise<ActionResult>) => {
  switch (click.kind) {
    case 'messages':
      return async () => (await import('@/messages/command')).decideByIds(click.choice, click.ids);
    case 'answer':
      return async () => (await import('@/messages/command')).answerById(click.id, click.reply);
    case 'session':
      return async () => (await import('@/workstations/sidebar/talk')).startTalk(click.topic, click.ref, LAUNCHERS);
    case 'responsibility':
      return async () => (await import('@/responsibilities/command')).actOnJob(click.verb, click.name);
  }
};

/**
 * Runs one of the sidebar's clicks the way the CLI would; every one but an opening redraws the feed. A line
 * outside the grammar is refused.
 */
export const runClick = async (
  click: ClickLine,
  station: Pick<Workstation, 'openFile'> | undefined = workstationHere(process.env)
): Promise<ActionResult> => {
  if (click.kind === 'refused') {
    return { status: ACTION_STATUS.failed, line: "Refused: only the sidebar's buttons run here." };
  }
  if (click.kind === 'open') {
    return openTarget(click.href, station);
  }
  const result = await runOf(click)().catch((error: unknown): ActionResult => ({
    status: ACTION_STATUS.failed,
    line: `Didn't work: ${reasonOf(error)}`
  }));
  redrawHome(FOLDERS.HOME);
  return result;
};

/** `workstations sidebar …`, for an app that shows this home's sidebar. Returns the exit code. */
export const runSidebarCommand = async ([verb, ...rest]: readonly string[]): Promise<number> => {
  if (verb === 'act') {
    // Always 0: the result says how it went, so the app that asked reads it rather than an error.
    console.log(JSON.stringify(await runClick(parseLine(rest.join(' ')))));
    return 0;
  }
  if (verb !== 'refresh' && verb !== 'page') {
    console.error(USAGE);
    return 1;
  }
  if (redrawHome(FOLDERS.HOME) === 'failed') {
    console.error(FEED_FAILED);
    return 1;
  }
  if (verb === 'page') {
    // The plugin's own page, never the copy in the home, which the agent can edit.
    await Bun.write(Bun.stdout, sidebarPageFor(FOLDERS.HOME));
  }
  return 0;
};
