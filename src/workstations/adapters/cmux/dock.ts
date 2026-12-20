import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isRecord } from '@/shared/json-block';
import { slugify } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { parseJson } from '../../../../mods/heartbeat/contract';
import { dockConfigPath, dockOpens, opensPage, pageDocked, sidebarControls } from '../../../../mods/workstations/adapters/cmux/read';
import { callCmux, cmuxJson, type CmuxCall } from './app';

interface DockAgent {
  name: string;
  /** `file://` URL of the agent's own sidebar page. */
  page: string;
}

const CONTROL_PREFIX = 'agentlayer-';
// The one control every agent shared before each had its own; it showed the last agent to install.
const SHARED_CONTROL_ID = 'agentlayer-sidebar';

const tabUrl = (page: string): string => `${page}#host=cmux`;

export const dockControl = (id: string, agent: DockAgent) => ({ id, title: agent.name, type: 'browser', url: tabUrl(agent.page), chrome: false });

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

/**
 * Puts the page in the Dock of the cmux window this runs in, unless it is there already, and shows the Dock. Also the
 * way back to a tab that was closed: cmux keeps a closed one closed.
 */
export const showInDock = (agent: DockAgent, call: (args: string[]) => CmuxCall = callCmux): 'shown' | 'already' | 'failed' => {
  const already = pageDocked(cmuxJson(['--json', 'tree'], call), agent.page);
  const shown = already || call(['new-surface', '--type', 'browser', '--placement', 'dock', '--url', tabUrl(agent.page)]).ok;
  if (!shown) {
    return 'failed';
  }
  call(['right-sidebar', 'set', 'dock']);
  return already ? 'already' : 'shown';
};
