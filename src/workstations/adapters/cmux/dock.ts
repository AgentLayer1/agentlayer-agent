import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { isRecord } from '@/shared/json-block';
import { slugify } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { parseJson } from '../../../../mods/heartbeat/contract';
import { CONTROL_PREFIX, dockConfigPath, dockOpens, dockTabs, opensPage } from '../../../../mods/workstations/adapters/cmux/read';
import { samePage } from '../../../../mods/workstations/page';
import { callCmux, cmuxJson, type CmuxCall } from './app';

interface DockAgent {
  name: string;
  /** `file://` URL of the agent's own sidebar page. */
  page: string;
}

// Opened from the config with `chrome: false`, a tab has no address bar: cmux's CLI can only open one with it.
export const dockControl = (id: string, agent: DockAgent) => ({ id, title: agent.name, type: 'browser', url: `${agent.page}#host=cmux`, chrome: false });

type Merged = { kind: 'write'; text: string } | { kind: 'present' } | { kind: 'unreadable' };

/** The Dock config with one control for this agent's page, in the place of any it had; every other control stays. */
export const withAgentControl = (text: string | null, agent: DockAgent): Merged => {
  try {
    const config: unknown = text === null ? {} : JSON.parse(text);
    const controls: unknown = isRecord(config) ? (config.controls ?? []) : null;
    if (!isRecord(config) || !Array.isArray(controls)) {
      return { kind: 'unreadable' };
    }
    const mine = controls.filter((control) => opensPage(control, agent.page));
    // One control of its own stays as the operator left it (a title they changed, its place in the list).
    if (mine.length === 1) {
      return { kind: 'present' };
    }
    const others = controls.filter((control) => !mine.includes(control));
    const taken = new Set(others.flatMap((control) => (isRecord(control) && typeof control.id === 'string' ? [control.id] : [])));
    const base = `${CONTROL_PREFIX}${slugify(agent.name) || 'agent'}`;
    // Two agents of one name each keep a control of their own; one more name than there are taken ids is always free.
    const id = [base, ...[...taken].map((_, index) => `${base}-${index + 2}`)].find((candidate) => !taken.has(candidate)) ?? base;
    // Everything before the first of its controls is another's, so that index is its place among the others too.
    const at = mine.length === 0 ? others.length : controls.indexOf(mine[0]);
    const next = [...others.slice(0, at), dockControl(id, agent), ...others.slice(at)];
    return { kind: 'write', text: `${JSON.stringify({ ...config, controls: next }, null, 2)}\n` };
  } catch {
    return { kind: 'unreadable' };
  }
};

// A backup never replaces an earlier one, however many land in one second.
const backupPath = (path: string, now: Date): string => {
  const base = `${path}.bak-${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;
  const free = (n: number): string => {
    const candidate = n === 1 ? base : `${base}-${n}`;
    return existsSync(candidate) ? free(n + 1) : candidate;
  };
  return free(1);
};

/**
 * Gives this agent its own control in the Dock config new cmux windows start from, backing the file up first as cmux
 * asks; a config that already has it, or that isn't one, is left as it is.
 */
export const writeDockControl = (
  agent: DockAgent,
  path: string = dockConfigPath(homedir()),
  now: Date = new Date()
): 'written' | 'present' | 'unreadable' => {
  restoreDockConfig(path, now);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const merged = withAgentControl(text, agent);
  if (merged.kind !== 'write') {
    return merged.kind;
  }
  if (text !== null) {
    copyFileSync(path, backupPath(path, now));
  }
  writeFileAtomic(path, merged.text);
  return 'written';
};

/** Whether the Dock config opens this page in new windows. */
export const dockHasPage = (page: string, path: string = dockConfigPath(homedir())): boolean =>
  dockOpens(existsSync(path) ? parseJson(readFileSync(path, 'utf8')) : null, page);

// Where the config waits while the Dock reloads; a run cut short leaves it here, and the next one puts it back.
const ASIDE = '.agentlayer-reload';
// How long cmux takes to look at the config after the Dock is shown, which it does off the main thread.
const SETTLE_MS = 1_000;
const TREE = ['--json', 'tree', '--all'];

/** What reopening reaches cmux and waits with; tests swap them. */
interface DockReach {
  call: (args: string[]) => CmuxCall;
  wait: (ms: number) => void;
  path: string;
}

const reach = (): DockReach => ({ call: callCmux, wait: (ms) => Bun.sleepSync(ms), path: dockConfigPath(homedir()) });

/**
 * Puts back a Dock config a reload cut short left aside, so cmux is never left without one. When a config has
 * appeared in its place since, the one left aside is kept as a backup rather than lost to the next reload.
 */
export const restoreDockConfig = (path: string = dockConfigPath(homedir()), now: Date = new Date()): void => {
  const aside = `${path}${ASIDE}`;
  if (existsSync(aside)) {
    renameSync(aside, existsSync(path) ? backupPath(path, now) : path);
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
  // A tab's url stays empty until its page has loaded; only then does its title, the agent's name, stand in for it.
  const shown = dockTabs(tree).some((tab) => (tab.url ? samePage(tab.url, agent.page) : tab.title === agent.name));
  if (shown) {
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
    // A config written meanwhile stays, and this one is kept beside it as a backup.
    restoreDockConfig(path);
  }
  showDockAgain();
  return 'reopening';
};
