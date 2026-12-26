import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { FOLDERS } from '@/config';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { agentDisplayName } from '@/shared/agent-name';
import { CLI_COMMAND } from '@/shared/naming';
import { buildWork } from '@/work/build';
import type { CommandArgs, Workstation } from '@/workstations/contract';
import { LAUNCHERS, redrawHome, workstationHere, workstationNamed, WORKSTATIONS } from '@/workstations/registry';
import { fileIn, folderIn, parseLine, placed, type ClickLine } from '@/workstations/sidebar/clicks';
import { sidebarPageFor, writeSidebarPage } from '@/workstations/sidebar/page';

const FEED_FAILED = 'The sidebar’s data couldn’t be written; the reason is in the plugin log.';
const USAGE = `Usage: ${CLI_COMMAND} workstations sidebar <install [--workstation=<name>]|refresh|page|act <line>> | workstations <name> <verb>`;

const sidebarData = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), 'utf8'));
  } catch {
    return null;
  }
};

// A listed folder is revealed in Finder, never opened: an app bundle is a folder too, and `open` would launch it outside
// the sandbox. A file in the home opens only in the workstation's own view of it, in the home's workspace: `open` would
// launch it, and a script would run.
const openTarget = ({ href, workspace }: Extract<ClickLine, { kind: 'open' }>, station: Pick<Workstation, 'openFile'> | undefined): ActionResult => {
  const folder = folderIn(href, sidebarData());
  if (folder && statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    return Bun.spawnSync(['/usr/bin/open', '-R', folder]).exitCode === 0
      ? { status: ACTION_STATUS.applied, line: `Showed ${basename(folder)} in Finder.` }
      : { status: ACTION_STATUS.failed, line: `Finder didn’t show ${basename(folder)}.` };
  }
  const file = fileIn(href, FOLDERS.HOME);
  if (!file || !station?.openFile) {
    return { status: ACTION_STATUS.failed, line: 'Refused: not one of this agent’s folders, or a file with no workstation to show it.' };
  }
  try {
    station.openFile(FOLDERS.HOME, file, workspace ?? null);
    return { status: ACTION_STATUS.applied, line: `Opened ${basename(file)}.` };
  } catch (error) {
    return { status: ACTION_STATUS.failed, line: `${basename(file)} didn’t open: ${error instanceof Error ? error.message : String(error)}` };
  }
};

// What a click runs loads only when one does, so the sidebar's other verbs start without it.
const runOf = (click: Exclude<ClickLine, { kind: 'refused' | 'open' }>): (() => Promise<ActionResult>) => {
  switch (click.kind) {
    case 'messages':
      return async () => (await import('@/messages/command')).decideByIds(click.choice, click.ids, click.workspace);
    case 'session':
      return async () => (await import('@/workstations/sidebar/talk')).startTalk(click.topic, click.ref, click.workspace, LAUNCHERS);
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
    return openTarget(click, station);
  }
  const result = await runOf(click)().catch((error: unknown): ActionResult => ({
    status: ACTION_STATUS.failed,
    line: `Didn't work: ${error instanceof Error ? error.message : String(error)}`
  }));
  redrawHome(FOLDERS.HOME);
  return result;
};

/** A click line from the sidebar page, one that opens a session or a file placed in this home's workspace. */
export const act = (line: string): Promise<ActionResult> =>
  runClick(placed(parseLine(line), () => workstationHere(process.env)?.sidebar?.workspaceFor(FOLDERS.HOME, agentDisplayName()) ?? null));

// This home’s sidebar page, written and put in the workstation named, else the one this runs inside.
const install = (named: string | undefined): number => {
  const station = named ? workstationNamed(named) : workstationHere(process.env);
  if (!station?.sidebar) {
    const shows = WORKSTATIONS.filter((each) => each.sidebar).map((each) => each.name);
    console.error(
      named
        ? `${named} can’t show the sidebar; one of ${shows.join(', ')} can.`
        : `Run this from a terminal inside a workstation that shows the sidebar (${shows.join(', ')}), or name one with --workstation=<name>.`
    );
    return 1;
  }
  const work = buildWork();
  if (writeSidebarPage(FOLDERS.HOME) === 'failed') {
    console.error('The sidebar page couldn’t be written; the reason is in the plugin log.');
    return 1;
  }
  if (redrawHome(FOLDERS.HOME, work) === 'failed') {
    console.error(FEED_FAILED);
    return 1;
  }
  const { ok, line } = station.sidebar.install(FOLDERS.HOME, work.agent.name);
  (ok ? console.log : console.error)(line);
  return ok ? 0 : 1;
};

/**
 * `workstations sidebar …`, the verbs every workstation shares, which act on this home. Returns the exit code.
 */
export const runSidebarCommand = async (args: readonly string[], named: string | undefined): Promise<number> => {
  const [verb, ...rest] = args;
  if (verb === 'act') {
    // Always 0: the result says how it went, so the runner that asked reads it rather than an error.
    console.log(JSON.stringify(await act(rest.join(' '))));
    return 0;
  }
  if (verb === 'install') {
    return install(named);
  }
  if (verb === 'refresh') {
    if (redrawHome(FOLDERS.HOME) === 'failed') {
      console.error(FEED_FAILED);
      return 1;
    }
    return 0;
  }
  if (verb === 'page') {
    // For an app that shows the page itself: the plugin's own page, never the copy in the home, which the agent can edit.
    if (redrawHome(FOLDERS.HOME) === 'failed') {
      console.error(FEED_FAILED);
      return 1;
    }
    await Bun.write(Bun.stdout, sidebarPageFor(FOLDERS.HOME));
    return 0;
  }
  console.error(USAGE);
  return 1;
};

/** `workstations <name> <verb>`: one workstation's own verbs, which need no home. Returns the exit code. */
export const runStationCommand = (name: string | undefined, args: CommandArgs): number => {
  const station = name ? workstationNamed(name) : undefined;
  if (!station?.command) {
    console.error(USAGE);
    return 1;
  }
  return station.command(args);
};
