import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isRecord } from '@/shared/json-block';
import { writeFileAtomic } from '@/shared/utils';
import { DOCK_CONTROL_ID as CONTROL_ID, dockedSidebars } from '../../../../mods/workstations/adapters/cmux/read';
import { callCmux, cmuxJson, type CmuxCall } from './app';

// cmux's personal Dock config, which seeds the Dock of every new window.
const dockFile = (): string => join(homedir(), '.config', 'cmux', 'dock.json');

export const dockControl = (page: string) => ({ id: CONTROL_ID, title: 'Agents', type: 'browser', url: `${page}#host=cmux`, chrome: false });

type Merged = { kind: 'add'; text: string } | { kind: 'present' } | { kind: 'unreadable' };

export const withSidebarControl = (text: string | null, control: ReturnType<typeof dockControl>): Merged => {
  if (text === null) {
    return { kind: 'add', text: `${JSON.stringify({ controls: [control] }, null, 2)}\n` };
  }
  try {
    const config: unknown = JSON.parse(text);
    const controls = isRecord(config) ? (config.controls ?? []) : null;
    if (!isRecord(config) || !Array.isArray(controls)) {
      return { kind: 'unreadable' };
    }
    return controls.some((item) => isRecord(item) && item.id === CONTROL_ID)
      ? { kind: 'present' }
      : { kind: 'add', text: `${JSON.stringify({ ...config, controls: [...controls, control] }, null, 2)}\n` };
  } catch {
    return { kind: 'unreadable' };
  }
};

const stamp = (now: Date): string => now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * Adds the sidebar to the Dock config new cmux windows start from, backing the file up first as cmux asks; a config
 * that already has it, or that isn't one, is left as it is.
 */
export const seedDock = (page: string, path: string = dockFile(), now: Date = new Date()): 'added' | 'present' | 'unreadable' => {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const merged = withSidebarControl(text, dockControl(page));
  if (merged.kind !== 'add') {
    return merged.kind;
  }
  if (text !== null) {
    copyFileSync(path, `${path}.bak-${stamp(now)}`);
  }
  writeFileAtomic(path, merged.text);
  return 'added';
};

export const dockSeeded = (path: string = dockFile()): boolean =>
  existsSync(path) && withSidebarControl(readFileSync(path, 'utf8'), dockControl('')).kind === 'present';

/** Puts the page in the Dock of the cmux window this runs in, unless an agent's sidebar page is docked there already. */
export const showInDock = (page: string, call: (args: string[]) => CmuxCall = callCmux): 'shown' | 'already' | 'failed' => {
  if (dockedSidebars(cmuxJson(['--json', 'tree'], call)).length > 0) {
    return 'already';
  }
  return call(['new-surface', '--type', 'browser', '--placement', 'dock', '--url', dockControl(page).url]).ok ? 'shown' : 'failed';
};
