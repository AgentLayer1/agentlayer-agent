import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { reportAdapter } from '@/reports/notes';
import type { SessionLauncher } from '@/sessions/launch';
import { agentDisplayName } from '@/shared/agent-name';
import { log } from '@/shared/log';
import { buildWork } from '@/work/build';
import type { Work } from '@/work/model';
import { appWorkstation } from '@/workstations/adapters/app/workstation';
import { macosWorkstation } from '@/workstations/adapters/macos/workstation';
import type { Workstation } from '@/workstations/contract';
import { redrawSidebarFeed } from '@/workstations/sidebar/feed';

/** Every workstation the plugin works with. A new one is an adapter folder and a line here. */
export const WORKSTATIONS: readonly Workstation[] = [appWorkstation, macosWorkstation];

/** The workstation this process runs under, read from its environment; undefined under none. */
export const workstationHere = (env: Readonly<Record<string, string | undefined>>): Workstation | undefined =>
  WORKSTATIONS.find((station) => station.isHere(env));

/** Every way to open a session; with none that can be reached from here, a Start prints what to run by hand. */
export const LAUNCHERS: readonly SessionLauncher[] = WORKSTATIONS.flatMap(({ isHere, start }) => (start ? [{ isHere, start }] : []));

/** Every place a note can reach the operator. */
export const NOTE_ADAPTERS: readonly NoteAdapter[] = [reportAdapter, ...WORKSTATIONS.flatMap((station) => station.notes ?? [])];

/** Every way a responsibility can tell the operator something now, first available first. */
export const ALERT_ADAPTERS: readonly AlertAdapter[] = WORKSTATIONS.flatMap((station) => station.alert ?? []);

/**
 * Redraws the sidebar's data: from the model a rebuild hands in, else from a fresh scan, since a summary or task changed
 * since the last rebuild would otherwise be undone.
 */
export const redrawHome = (home: string, work: Work = buildWork()): 'written' | 'unchanged' | 'failed' =>
  redrawSidebarFeed(home, work);

/** Tells the operator new proposals are waiting, wherever a workstation reaches them; one that fails is logged. */
export const announceProposals = (titles: readonly string[]): void =>
  WORKSTATIONS.forEach((station) => {
    try {
      station.announce?.(titles, agentDisplayName());
    } catch (error) {
      log.with('proposals').warn(`The new proposals weren't announced: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
