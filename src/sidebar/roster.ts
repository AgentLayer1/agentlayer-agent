import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { env } from '@/shared/env';
import { isRecord } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { writeFileAtomic } from '@/shared/utils';

export interface RosterAgent {
  name: string;
  emoji: string;
  home: string;
  /** `file://` URL of the agent's own sidebar page. */
  page: string;
}

const CALL = 'agentPanel.roster(';

/** The machine's roster, in the per-user state folder every agent home shares, or under `AGENT_STATE_HOME`. */
export const rosterPath = (): string =>
  rosterIn(
    env('AGENT_STATE_HOME') ??
      (process.platform === 'win32' ? (env('LOCALAPPDATA') ?? join(homedir(), 'AppData', 'Local')) : join(homedir(), '.local', 'state')),
    pluginName()
  );

/** The roster under a state folder, for a plugin of that name. */
export const rosterIn = (stateRoot: string, plugin: string): string => join(stateRoot, plugin, 'sidebar', 'agents.js');

export const rosterUrl = (): string => pathToFileURL(rosterPath()).href;

const isAgent = (value: unknown): value is RosterAgent =>
  isRecord(value) && ['name', 'emoji', 'home', 'page'].every((key) => typeof value[key] === 'string');

/** The roster as written, or none when the file is missing or isn't one. */
export const readRoster = (path: string = rosterPath()): RosterAgent[] => {
  try {
    const text = readFileSync(path, 'utf8').trim();
    const json: unknown = JSON.parse(text.slice(CALL.length, text.lastIndexOf(')')));
    return Array.isArray(json) ? json.filter(isAgent) : [];
  } catch {
    return [];
  }
};

/**
 * Puts this agent in the roster, or brings its record up to date, and drops agents whose folder is gone. Writes only
 * when something changed.
 */
export const joinRoster = (agent: RosterAgent, path: string = rosterPath()): 'written' | 'unchanged' => {
  const current = readRoster(path);
  const next = [...current.filter((other) => other.home !== agent.home && existsSync(other.home)), agent].toSorted(
    (a, b) => a.name.localeCompare(b.name)
  );
  if (JSON.stringify(next) === JSON.stringify(current)) {
    return 'unchanged';
  }
  writeFileAtomic(path, `${CALL}${JSON.stringify(next)});\n`);
  return 'written';
};
