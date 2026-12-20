import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FILES, FOLDERS } from '@/config';
import { ACTION_STATUS, recordActivity, type ActionResult } from '@/shared/activity';
import { CLI_COMMAND } from '@/shared/naming';
import { buildWork } from '@/work/build';
import type { CommandArgs } from '@/workstations/contract';
import { LAUNCHERS, redrawHome, workstationHere, workstationNamed, WORKSTATIONS } from '@/workstations/registry';
import { folderIn, parseLine, placed, type ClickLine } from '@/workstations/sidebar/clicks';
import { writeSidebarPage } from '@/workstations/sidebar/page';

const USAGE = `Usage: ${CLI_COMMAND} workstations sidebar <install [--workstation=<name>]|refresh|act <line>> | workstations <name> <verb>`;

const sidebarData = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), 'utf8'));
  } catch {
    return null;
  }
};

const openFolder = (href: string): ActionResult => {
  const path = folderIn(href, sidebarData());
  if (!path) {
    return { status: ACTION_STATUS.failed, line: 'Refused: not one of this agent’s folders.' };
  }
  return Bun.spawnSync(['/usr/bin/open', path]).exitCode === 0
    ? { status: ACTION_STATUS.applied, line: `Opened ${basename(path)} in Finder.` }
    : { status: ACTION_STATUS.failed, line: `Finder didn’t open ${basename(path)}.` };
};

// What a click runs loads only when one does, so the sidebar's other verbs start without it.
const planOf = (click: Exclude<ClickLine, { kind: 'refused' | 'open' }>) => {
  switch (click.kind) {
    case 'messages':
      return {
        verb: click.choice,
        target: click.id,
        run: async () => (await import('@/messages/command')).decideById(click.choice, click.id, click.workspace)
      };
    case 'session':
      return {
        verb: click.topic,
        target: click.ref,
        run: async () => (await import('@/workstations/sidebar/talk')).startTalk(click.topic, click.ref, click.workspace, LAUNCHERS)
      };
    case 'responsibility':
      return { verb: click.verb, target: click.name, run: async () => (await import('@/responsibilities/command')).actOnJob(click.verb, click.name) };
  }
};

/**
 * Runs one of the sidebar's clicks the way the CLI would; every one but a folder opening is recorded and redraws the
 * feed. A line outside the grammar is refused and recorded nowhere.
 */
export const runClick = async (click: ClickLine): Promise<ActionResult> => {
  if (click.kind === 'refused') {
    return { status: ACTION_STATUS.failed, line: "Refused: only the sidebar's buttons run here." };
  }
  if (click.kind === 'open') {
    return openFolder(click.href);
  }
  const { verb, target, run } = planOf(click);
  const result = await run().catch((error: unknown): ActionResult => ({
      status: ACTION_STATUS.failed,
      line: `Didn't work: ${error instanceof Error ? error.message : String(error)}`
    }));
  recordActivity({ verb, target, ...result });
  redrawHome(FOLDERS.HOME);
  return result;
};

/** A click line from the sidebar page, a session-opening one placed in the workspace the operator is in now. */
export const act = (line: string): Promise<ActionResult> =>
  runClick(placed(parseLine(line), () => workstationHere(process.env)?.sidebar?.activeWorkspace() ?? null));

// This home's sidebar page, written and in the roster, put in the workstation named, else the one this runs inside.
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
  if (writeSidebarPage(FOLDERS.HOME, work) === 'failed') {
    console.error('The sidebar page couldn’t be written; the reason is in the plugin log.');
    return 1;
  }
  redrawHome(FOLDERS.HOME, work);
  const { ok, line } = station.sidebar.install(pathToFileURL(FILES.SIDEBAR_PAGE).href, work.agent.name);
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
    redrawHome(FOLDERS.HOME);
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
