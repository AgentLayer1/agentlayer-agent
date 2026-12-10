/**
 * Everything AgentLayer put on this machine, in the order it comes off: each agent's own items with its folder last,
 * then what the agents share, the settings the setup had pasted, and what was left behind. Reads only.
 */
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseSidebar, sidebarFile } from '@/cmux/file';
import { codexDataDir } from '@/hosts/codex';
import { isRecord } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName, resolveEnv } from '@/shared/naming';
import { resolvedPath, samePath } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { antigravityItems } from './antigravity';
import { claudeItems } from './claude';
import { codexItems } from './codex';
import {
  at,
  GROUPS,
  isAgentHome,
  readJson,
  readToml,
  strings,
  type FootprintDirs,
  type FootprintItem,
  type Machine
} from './items';
import { machineItems } from './machine';

export const defaultDirs = (platform: NodeJS.Platform = process.platform): FootprintDirs => {
  const user = homedir();
  return {
    user,
    claude: resolveEnv('CLAUDE_CONFIG_DIR') ?? join(user, '.claude'),
    codex: codexDataDir(),
    gemini: join(user, '.gemini'),
    temp: tmpdir(),
    state:
      platform === 'win32'
        ? (resolveEnv('LOCALAPPDATA') ?? join(user, 'AppData', 'Local'))
        : join(user, '.local', 'state'),
    agents: join(user, 'Documents', 'Agents'),
    plugin: PLUGIN_SOURCE_ROOT,
    platform
  };
};

const sidebarHomes = (dirs: FootprintDirs): string[] => {
  try {
    const text = readFileSync(sidebarFile(join(dirs.user, '.config', 'cmux', 'sidebars')), 'utf-8');
    return Object.keys(parseSidebar(text)?.homes ?? {});
  } catch {
    return [];
  }
};

/** Every folder some record names as an agent; the ones that still are agents are the machine's agents. */
const candidates = (dirs: FootprintDirs, plugin: string, asked: string | undefined): string[] => {
  const installed = readJson(join(dirs.claude, 'plugins', 'installed_plugins.json')).plugins;
  const installs = Object.entries(isRecord(installed) ? installed : {})
    .filter(([id]) => id.startsWith(`${plugin}@`))
    .flatMap(([, entries]) => (Array.isArray(entries) ? entries : []))
    .flatMap((entry) => (isRecord(entry) && typeof entry.projectPath === 'string' ? [entry.projectPath] : []));
  const codex = readToml(join(dirs.codex, 'config.toml'));
  const hooks = at(codex, 'hooks', 'state');
  const codexFolders = [
    ...Object.keys(isRecord(codex.projects) ? codex.projects : {}),
    ...Object.keys(isRecord(hooks) ? hooks : {}).flatMap(
      (key) => /^(.*)[\\/]\.codex[\\/]hooks\.json:/.exec(key)?.[1] ?? []
    )
  ];
  const settings = readJson(join(dirs.claude, 'settings.json'));
  const pinned = at(settings, 'env', 'AGENT_HOME');
  const autoMode = strings(at(settings, 'autoMode', 'environment'))
    .filter((entry) => entry.startsWith('Agent homes:'))
    .flatMap((entry) => (entry.slice('Agent homes:'.length).split(' — ')[0] ?? '').split(/,|\s+and\s+/))
    .map((path) => path.trim())
    .filter((path) => path.startsWith('/') || /^[a-z]:/i.test(path));
  return [
    ...listDirs(dirs.agents).map((name) => join(dirs.agents, name)),
    ...installs,
    ...codexFolders,
    ...sidebarHomes(dirs),
    ...autoMode,
    ...(typeof pinned === 'string' ? [pinned] : []),
    ...(asked ? [asked] : [])
  ].map((path) => resolve(path));
};

export interface FootprintQuery {
  dirs?: FootprintDirs;
  /** One agent: its own items, and what the agents share only when it is the last. */
  home?: string;
  /** One item, wherever it falls: how a guide asks whether it's gone. */
  id?: string;
}

export interface Footprint {
  /** Every agent on this machine. */
  homes: string[];
  /** The agent asked about, as the machine knows it. */
  home?: string;
  /** The agents that stay when the one asked about goes. */
  remaining: string[];
  items: FootprintItem[];
}

const ORDER = [GROUPS.SHARED, GROUPS.PASTED, GROUPS.LEFTOVER];

export const gatherFootprint = ({ dirs = defaultDirs(), home, id }: FootprintQuery = {}): Footprint => {
  const plugin = pluginName();
  const asked = home === undefined ? undefined : resolve(home);
  const homes = candidates(dirs, plugin, asked)
    .filter((path) => isAgentHome(path, plugin))
    .map(resolvedPath)
    .filter((path, index, all) => all.findIndex((other) => samePath(other, path, dirs.platform)) === index);
  const machine: Machine = { dirs, plugin, homes };
  const { first, last } = machineItems(machine);
  const all = [...claudeItems(machine), ...codexItems(machine), ...antigravityItems(machine), ...first, ...last];
  const target =
    asked === undefined ? undefined : homes.find((path) => samePath(path, resolvedPath(asked), dirs.platform));
  const remaining = homes.filter((path) => path !== target);
  if (id !== undefined) {
    return { homes, remaining: homes, items: all.filter((item) => item.id === id) };
  }
  const ofHome = (path: string): FootprintItem[] =>
    all.filter((item) => item.group === GROUPS.AGENT && item.home === path);
  const rest = ORDER.flatMap((group) => all.filter((item) => item.group === group));
  if (asked === undefined) {
    return { homes, remaining, items: [...homes.flatMap(ofHome), ...rest] };
  }
  return {
    homes,
    ...(target && { home: target }),
    remaining,
    items: [...(target ? ofHome(target) : []), ...(remaining.length === 0 ? rest : [])]
  };
};
