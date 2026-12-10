/**
 * Everything AgentLayer put on this machine, in the order it comes off: each agent's own items with its folder last,
 * then what the agents share, the settings the setup had pasted, what was left behind, and last the copy of the plugin
 * this list runs from. Reads only.
 */
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseSidebar, sidebarFile } from '@/cmux/file';
import { codexDataDir } from '@/hosts/codex';
import { isRecord, stringsOf, valueAt } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName, resolveEnv } from '@/shared/naming';
import { isInside, resolvedPath, samePath } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { antigravityItems } from './antigravity';
import { claudeItems, listedHomes } from './claude';
import { codexItems, trustKey } from './codex';
import { GROUPS, isAgentHome, readJson, readToml, type FootprintDirs, type FootprintItem, type Machine } from './items';
import { machineItems } from './machine';

const defaultDirs = (): FootprintDirs => {
  const user = homedir();
  return {
    user,
    claude: resolveEnv('CLAUDE_CONFIG_DIR') ?? join(user, '.claude'),
    codex: codexDataDir(),
    gemini: join(user, '.gemini'),
    temp: tmpdir(),
    state:
      process.platform === 'win32'
        ? (resolveEnv('LOCALAPPDATA') ?? join(user, 'AppData', 'Local'))
        : join(user, '.local', 'state'),
    agents: join(user, 'Documents', 'Agents'),
    plugin: PLUGIN_SOURCE_ROOT,
    platform: process.platform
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
  const hooks = valueAt(codex, 'hooks', 'state');
  const codexFolders = [
    ...Object.keys(isRecord(codex.projects) ? codex.projects : {}),
    ...Object.keys(isRecord(hooks) ? hooks : {}).flatMap((key) => trustKey(key)?.folder ?? [])
  ];
  const settings = readJson(join(dirs.claude, 'settings.json'));
  const pinned = valueAt(settings, 'env', 'AGENT_HOME');
  return [
    ...listDirs(dirs.agents).map((name) => join(dirs.agents, name)),
    ...installs,
    ...codexFolders,
    ...sidebarHomes(dirs),
    ...stringsOf(valueAt(settings, 'autoMode', 'environment')).flatMap((entry) => listedHomes(entry, dirs.user)),
    ...(typeof pinned === 'string' ? [pinned] : []),
    ...(asked ? [asked] : [])
  ].map((path) => resolve(path));
};

interface FootprintQuery {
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

const ORDER = [GROUPS.SHARED, GROUPS.PASTED, GROUPS.LEFTOVER, GROUPS.PLUGIN];

export const gatherFootprint = ({ dirs = defaultDirs(), home, id }: FootprintQuery = {}): Footprint => {
  const plugin = pluginName();
  const asked = home === undefined ? undefined : resolve(home);
  const homes = candidates(dirs, plugin, asked)
    .filter((path) => isAgentHome(path, plugin))
    .map(resolvedPath)
    .filter((path, index, all) => all.findIndex((other) => samePath(other, path, dirs.platform)) === index);
  const machine: Machine = { dirs, plugin, homes };
  const running = resolvedPath(dirs.plugin);
  // The copy of the plugin this list runs from, and anything inside it, comes off last: a guide checks every step with
  // this list, so it must outlast them all.
  const holdsList = ({ path }: FootprintItem): boolean =>
    isInside(running, resolvedPath(path), dirs.platform) || isInside(resolvedPath(path), running, dirs.platform);
  const all = [
    ...claudeItems(machine),
    ...codexItems(machine),
    ...antigravityItems(machine),
    ...machineItems(machine)
  ].map(
    (item): FootprintItem => (item.group !== GROUPS.AGENT && holdsList(item) ? { ...item, group: GROUPS.PLUGIN } : item)
  );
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
