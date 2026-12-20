/**
 * How the plugin reaches the operator's surfaces, one import per adapter. The cores take these and never import an
 * adapter themselves.
 */
import { cmuxLauncher } from '@/cmux/launcher';
import { redrawSidebar } from '@/cmux/lifecycle';
import { cmuxAlert, cmuxNotesAdapter, cmuxProposalsAnnouncer } from '@/cmux/notes';
import { macAlert, macNotesAdapter } from '@/desktop/notify';
import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { reportAdapter } from '@/reports/notes';
import { redrawSidebarFeed } from '@/sidebar/feed';
import type { SessionLauncher } from '@/sessions/launch';
import { agentDisplayName } from '@/shared/agent-name';
import { log } from '@/shared/log';

/**
 * Every way to open a session beside this one; with none that can reach it, a Start prints what to run by hand.
 */
export const LAUNCHERS: readonly SessionLauncher[] = [cmuxLauncher];

/**
 * Every place a note can reach the operator.
 */
export const NOTE_ADAPTERS: readonly NoteAdapter[] = [reportAdapter, cmuxNotesAdapter, macNotesAdapter];

/**
 * Every way a responsibility can tell the operator something now, first available first.
 */
export const ALERT_ADAPTERS: readonly AlertAdapter[] = [cmuxAlert, macAlert];

const SURFACES: readonly ((home: string) => void)[] = [redrawSidebar, redrawSidebarFeed];

/**
 * Redraws every surface that shows the home, after a proposal, a note or the heartbeat changed.
 */
export const redrawHome = (home: string): void => SURFACES.forEach((redraw) => redraw(home));

const ANNOUNCERS: readonly ((titles: readonly string[], agentName: string) => void)[] = [cmuxProposalsAnnouncer];

/**
 * Tells the operator new proposals are waiting, wherever an announcer reaches them; one that fails is logged.
 */
export const announceProposals = (titles: readonly string[]): void =>
  ANNOUNCERS.forEach((announce) => {
    try {
      announce(titles, agentDisplayName());
    } catch (error) {
      log.with('proposals').warn(`The new proposals weren't announced: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
