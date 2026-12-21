import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { isRecord } from '@/shared/json-block';
import { slugify } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { parseJson } from '../../../../mods/heartbeat/contract';
import { dockConfigPath, dockOpens, dockTabs, opensPage, sidebarControls } from '../../../../mods/workstations/adapters/cmux/read';
import { samePage } from '../../../../mods/workstations/page';
import { callCmux, cmuxJson, type CmuxCall } from './app';

interface DockAgent {
  name: string;
  /** `file://` URL of the agent's own sidebar page. */
  page: string;
}

const CONTROL_PREFIX = 'agentlayer-';
// The one control every agent shared before each had its own; it showed the last agent to install.
const SHARED_CONTROL_ID = 'agentlayer-sidebar';

// Opened from the config with `chrome: false`, a tab has no address bar: cmux's CLI can only open one with it.
export const dockControl = (id: string, agent: DockAgent) => ({ id, title: agent.name, type: 'browser', url: `${agent.page}#host=cmux`, chrome: false });

type Merged = { kind: 'write'; text: string } | { kind: 'present' } | { kind: 'unreadable' };

/**
 * The Dock config with one control for this agent's page, in the place of any it had (the shared one an earlier
 * install added included); every other control stays as it was.
 */
export const withAgentControl = (text: string | null, agent: DockAgent): Merged => {
  try {
    const config: unknown = text === null ? {} : JSON.parse(text);
    const controls: unknown = isRecord(config) ? (config.controls ?? []) : null;
    if (!isRecord(config) || !Array.isArray(controls)) {
      return { kind: 'unreadable' };
    }
    const mine = controls.filter((control) => opensPage(control, agent.page));
    const [own] = mine;
    // One control of its own stays as the operator left it (a title they changed, its place in the list).
    if (mine.length === 1 && isRecord(own) && own.id !== SHARED_CONTROL_ID) {
      return { kind: 'present' };
    }
    const others = controls.filter((control) => !mine.includes(control));
    // The shared id stays reserved, so a new control never looks like the one to take over.
    const taken = new Set([SHARED_CONTROL_ID, ...others.flatMap((control) => (isRecord(control) && typeof control.id === 'string' ? [control.id] : []))]);
    const base = `${CONTROL_PREFIX}${slugify(agent.name) || 'agent'}`;
    // Two agents of one name each keep a control of their own; one more name than there are taken ids is always free.
    const id = [base, ...[...taken].map((_, index) => `${base}-${index + 2}`)].find((candidate) => !taken.has(candidate)) ?? base;
    // Everything before the first of its controls is another's, so that index is its place among the others too.
    const at = own === undefined ? others.length : controls.indexOf(own);
    const next = [...others.slice(0, at), dockControl(id, agent), ...others.slice(at)];
    return { kind: 'write', text: `${JSON.stringify({ ...config, controls: next }, null, 2)}\n` };
  } catch {
    return { kind: 'unreadable' };
  }
};

const stamp = (now: Date): string => now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * Gives this agent its own control in the Dock config new cmux windows start from, backing the file up first as cmux
 * asks; a config that already has it, or that isn't one, is left as it is.
 */
export const writeDockControl = (
  agent: DockAgent,
  path: string = dockConfigPath(homedir()),
  now: Date = new Date()
): 'written' | 'present' | 'unreadable' => {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const merged = withAgentControl(text, agent);
  if (merged.kind !== 'write') {
    return merged.kind;
  }
  if (text !== null) {
    copyFileSync(path, `${path}.bak-${stamp(now)}`);
  }
  writeFileAtomic(path, merged.text);
  return 'written';
};

const readDock = (path: string): unknown => (existsSync(path) ? parseJson(readFileSync(path, 'utf8')) : null);

/** Whether the Dock config opens this page in new windows. */
export const dockHasPage = (page: string, path: string = dockConfigPath(homedir())): boolean => dockOpens(readDock(path), page);

/** Whether the Dock config opens any agent's page, which is the Mac using the sidebar there. */
export const dockHasSidebar = (path: string = dockConfigPath(homedir())): boolean => sidebarControls(readDock(path)).length > 0;

// Where the config waits while the Dock reloads; a run cut short leaves it here, and the next one puts it back.
const ASIDE = '.agentlayer-reload';
// How long cmux takes to look at the config after the Dock is shown, which it does off the main thread.
const SETTLE_MS = 1_000;
const TREE = ['--json', 'tree', '--all'];

/** What reopening reaches cmux and waits with; tests swap them. */
export interface DockReach {
  call: (args: string[]) => CmuxCall;
  wait: (ms: number) => void;
  path: string;
}

const reach = (): DockReach => ({ call: callCmux, wait: (ms) => Bun.sleepSync(ms), path: dockConfigPath(homedir()) });

/** Puts back a Dock config a reload cut short left aside, so cmux is never left without one. */
export const restoreDockConfig = (path: string = dockConfigPath(homedir())): void => {
  const aside = `${path}${ASIDE}`;
  if (existsSync(aside) && !existsSync(path)) {
    renameSync(aside, path);
  }
};

/**
 * Shows this agent's tab in the Dock of the cmux window this runs in. When the tab isn't there, the window's Dock is
 * rebuilt from the config, which brings back every agent's tab, stacked. cmux 0.65 has no command that reloads a Dock,
 * but rebuilds the one it shows when its config has appeared or gone since it last loaded one: so the config steps
 * aside while the Dock is shown, and comes back while it is shown again. cmux lands the rebuild only once the command
 * that asked has exited (measured on 0.65.2: no change while it ran, the new tabs right after), so this returns
 * `reopening` and the next run finds the tab.
 */
export const openInDock = (agent: DockAgent, { call, wait, path }: DockReach = reach()): 'already' | 'reopening' | 'outside' => {
  // Only the whole tree lists the Dock; dockTabs keeps to the window the operator is in.
  const tree = cmuxJson(TREE, call);
  if (tree === null) {
    return 'outside';
  }
  // The title too, since a tab's url stays empty until its page has loaded.
  const shown = (now: unknown): boolean => dockTabs(now).some((tab) => samePage(tab.url, agent.page) || tab.title === agent.name);
  if (shown(tree)) {
    call(['right-sidebar', 'set', 'dock']);
    return 'already';
  }
  const showDockAgain = (): void => {
    call(['right-sidebar', 'set', 'files']);
    wait(SETTLE_MS);
    call(['right-sidebar', 'set', 'dock']);
    wait(SETTLE_MS);
  };
  const aside = `${path}${ASIDE}`;
  renameSync(path, aside);
  try {
    showDockAgain();
  } finally {
    renameSync(aside, path);
  }
  showDockAgain();
  return 'reopening';
};
