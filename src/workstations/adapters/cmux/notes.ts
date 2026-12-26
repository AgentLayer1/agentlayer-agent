import { existsSync } from 'node:fs';
import { readRunner } from '@/heartbeat/view';
import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { callCmux, CMUX_APP, CMUX_NAME, type CmuxCall } from './app';
import type { WorkstationPlace } from '../../../../mods/workstations/contract';
import { runnerTab } from './places';

type Run = (args: string[]) => CmuxCall;

// A desktop notification cmux ties to the heartbeat's tab, so opening it lands there.
const notifyTab = (run: Run, tab: WorkstationPlace, title: string, body: string): void => {
  const place = ['--surface', tab.surfaceId, '--workspace', tab.workspaceId, '--desktop', 'true'];
  const result = run(['notify', '--title', title, '--body', body, ...place]);
  if (!result.ok) {
    throw new Error(result.output || 'cmux didn’t take the notification.');
  }
};

/**
 * Notes through cmux, over a given runner so a test can watch the calls.
 */
export const cmuxNotesAdapterWith = (
  run: Run,
  installed: () => boolean,
  heartbeatTab: () => WorkstationPlace | null
): NoteAdapter => ({
  name: CMUX_NAME,
  group: 'notify',
  available: () => heartbeatTab() !== null && installed(),
  deliver: (note, { agentName }) => {
    const tab = heartbeatTab();
    if (!tab) {
      throw new Error('The heartbeat has no cmux tab.');
    }
    notifyTab(run, tab, `${agentName} · Note`, note.title);
  }
});

export const cmuxNotesAdapter = cmuxNotesAdapterWith(
  callCmux,
  () => existsSync(CMUX_APP),
  () => runnerTab(readRunner())
);

/**
 * A responsibility's alert through cmux, tied to the heartbeat's tab, over a given runner so a test can watch the calls.
 */
export const cmuxAlertWith = (run: Run, installed: () => boolean, heartbeatTab: () => WorkstationPlace | null): AlertAdapter => ({
  name: CMUX_NAME,
  available: () => heartbeatTab() !== null && installed(),
  deliver: (title, body) => {
    const tab = heartbeatTab();
    if (!tab) {
      throw new Error('The heartbeat has no cmux tab.');
    }
    notifyTab(run, tab, title, body);
  }
});

export const cmuxAlert = cmuxAlertWith(
  callCmux,
  () => existsSync(CMUX_APP),
  () => runnerTab(readRunner())
);

/**
 * Tells the operator in the heartbeat's cmux tab that proposals were added; nothing where cmux or the tab isn't there.
 */
export const cmuxProposalsAnnouncerWith =
  (run: Run, installed: () => boolean, heartbeatTab: () => WorkstationPlace | null) =>
  (titles: readonly string[], agentName: string): void => {
    const tab = heartbeatTab();
    if (!tab || !installed() || !titles.length) {
      return;
    }
    const what = titles.length === 1 ? 'Proposal' : `${titles.length} proposals`;
    notifyTab(run, tab, `${agentName} · ${what}`, titles.join('; '));
  };

export const cmuxProposalsAnnouncer = cmuxProposalsAnnouncerWith(
  callCmux,
  () => existsSync(CMUX_APP),
  () => runnerTab(readRunner())
);
