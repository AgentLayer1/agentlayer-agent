import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { reportAdapter } from '@/reports/notes';
import type { SessionLauncher } from '@/sessions/launch';
import { agentDisplayName } from '@/shared/agent-name';
import { log } from '@/shared/log';
import { buildWork } from '@/work/build';
import type { Work } from '@/work/model';
import { appWorkstation } from '@/workstations/adapters/app/workstation';
import { cmuxWorkstation } from '@/workstations/adapters/cmux/workstation';
import { macosWorkstation } from '@/workstations/adapters/macos/workstation';
import type { Workstation } from '@/workstations/contract';
import { redrawSidebarFeed, type PlacesOf } from '@/workstations/sidebar/feed';

/**
 * Every workstation the plugin works with. The order only breaks ties between ones that can each reach the operator:
 * the Mac app first, since it opens what the operator chose in it, and the Mac's own notifications last. Which one is in
 * use is read from where a session runs. A new one is an adapter folder and a line here.
 */
export const WORKSTATIONS: readonly Workstation[] = [appWorkstation, cmuxWorkstation, macosWorkstation];

export const workstationNamed = (name: string): Workstation | undefined => WORKSTATIONS.find((station) => station.name === name);

/** The workstation this process runs inside, read from its environment; undefined outside every one. */
export const workstationHere = (env: Readonly<Record<string, string | undefined>>): Workstation | undefined =>
  WORKSTATIONS.find((station) => station.locate(env) !== null);

/**
 * Every way to open a session beside this one; with none that can reach it, a Start prints what to run by hand.
 */
export const LAUNCHERS: readonly SessionLauncher[] = WORKSTATIONS.flatMap(({ name, locate, start }) =>
  start ? [{ name, locate, start }] : []
);

/** The gitignored folders of their own that workstations keep in a repo, which a new worktree copies. */
export const LOCAL_DIRS: readonly string[] = WORKSTATIONS.flatMap((station) => station.localDirs ?? []);

/**
 * Every place a note can reach the operator.
 */
export const NOTE_ADAPTERS: readonly NoteAdapter[] = [reportAdapter, ...WORKSTATIONS.flatMap((station) => station.notes ?? [])];

/**
 * Every way a responsibility can tell the operator something now, first available first.
 */
export const ALERT_ADAPTERS: readonly AlertAdapter[] = WORKSTATIONS.flatMap((station) => station.alert ?? []);

const placesOf: PlacesOf = (state) =>
  Object.fromEntries(
    WORKSTATIONS.flatMap((station) => {
      const places = station.places?.(state);
      return places ? [[station.name, places]] : [];
    })
  );

/**
 * Redraws the sidebar's feed, with each workstation's places in it: from the model a rebuild hands in, else from a fresh
 * scan, since a summary or task changed since the last rebuild would otherwise be undone.
 */
export const redrawHome = (home: string, work: Work = buildWork()): 'written' | 'unchanged' | 'failed' =>
  redrawSidebarFeed(home, work, placesOf);

/**
 * Tells the operator new proposals are waiting, wherever a workstation reaches them; one that fails is logged.
 */
export const announceProposals = (titles: readonly string[]): void =>
  WORKSTATIONS.forEach((station) => {
    try {
      station.announce?.(titles, agentDisplayName());
    } catch (error) {
      log.with('proposals').warn(`The new proposals weren't announced: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
