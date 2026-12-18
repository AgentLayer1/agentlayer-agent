/**
 * The footprint's vocabulary: what one item AgentLayer left on a machine looks like, how it is removed, and the
 * snapshot of the machine every detector reads. Nothing here writes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isRecord } from '@/shared/json-block';
import { RUNTIME_DIR, recordedPlugin } from '@/shared/naming';
import { isInside, resolvedPath, samePath } from '@/shared/paths';
import { listDirs, toLf } from '@/shared/text';

/** `plugin` is the copy of the plugin this list runs from: it comes off after everything else. */
export const GROUPS = {
  AGENT: 'agent',
  SHARED: 'shared',
  PASTED: 'pasted',
  LEFTOVER: 'leftover',
  PLUGIN: 'plugin'
} as const;
export type Group = (typeof GROUPS)[keyof typeof GROUPS];

/**
 * How an item goes: commands to run in order; lines to delete from the file at the item's path, which the user owns
 * and is never edited for them; commands whose result can't be checked from here; or the agent's own folder, which is
 * kept unless asked twice.
 */
export type Removal =
  | { kind: 'command'; commands: string[]; note?: string }
  | { kind: 'edit'; lines: string[]; note: string; alternative?: string }
  | { kind: 'manual'; commands: string[]; note: string }
  | { kind: 'folder'; commands: string[] };

export interface FootprintItem {
  /** Stable across runs, so a guide can ask again whether this one item is still there. */
  id: string;
  group: Group;
  /** The agent it belongs to, when it belongs to one. */
  home?: string;
  /** What holds it: a host CLI, an app, the shell, the plugin. */
  area: string;
  title: string;
  why: string;
  /** Where it lives: the file or folder itself, or the file holding it. */
  path: string;
  removal: Removal;
}

export interface FootprintDirs {
  /** The user's own folder: `~`. */
  user: string;
  claude: string;
  codex: string;
  gemini: string;
  temp: string;
  /** Where a cloud-synced home keeps its history: `~/.local/state`, `%LOCALAPPDATA%` on Windows. */
  state: string;
  /** The folder the setup guide makes agents in. */
  agents: string;
  /** The plugin checkout this runs from. */
  plugin: string;
  platform: NodeJS.Platform;
}

/** What every detector reads, read once. */
export interface Machine {
  dirs: FootprintDirs;
  plugin: string;
  /** The agents on this machine: folders whose `.state/version.json` names this plugin. */
  homes: string[];
}

export type Json = Record<string, unknown>;

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

/** A file that exists but can't be read or parsed: the list stops rather than read it as empty. */
export class UnreadableFile extends Error {}

const unreadable = (path: string, error: unknown): UnreadableFile =>
  new UnreadableFile(`Can’t read ${path}: ${error instanceof Error ? error.message : String(error)}`);

/**
 * A file's text with LF line endings, or undefined when it is missing. One that exists but can't be read stops the
 * list, since reading it as empty would tick a half-edited setting as gone.
 */
const readExisting = (path: string): string | undefined => {
  try {
    return toLf(readFileSync(path, 'utf-8'));
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw unreadable(path, error);
  }
};

const readParsed = (path: string, parse: (text: string) => unknown): Json => {
  const text = readExisting(path);
  if (text === undefined) {
    return {};
  }
  try {
    const parsed = parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch (error) {
    throw unreadable(path, error);
  }
};

export const readJson = (path: string): Json => readParsed(path, JSON.parse);

export const readToml = (path: string): Json => readParsed(path, Bun.TOML.parse);

export const readLines = (path: string): string[] => readExisting(path)?.split('\n') ?? [];

/** For lines found because they equal what the setup recommended: the setup keeps no record of what was pasted. */
export const MATCHED_NOTE =
  'They are listed because they match what the setup recommended: one you had set yourself before is yours, so keep it.';

/** One item when the condition holds, none otherwise. */
export const when = (condition: boolean, item: FootprintItem): FootprintItem[] => (condition ? [item] : []);

/** An item about a folder: the agent's own while that folder is an agent, left behind once it isn't. */
export const ownedBy = (home: string | undefined): Pick<FootprintItem, 'group' | 'home'> =>
  home ? { group: GROUPS.AGENT, home } : { group: GROUPS.LEFTOVER };

export const isAgentHome = (path: string, plugin: string): boolean =>
  recordedPlugin(join(path, RUNTIME_DIR)) === plugin;

/** A file another project owns: one that can't be read is simply not the plugin's. */
export const manifestIn = (path: string): Json => {
  try {
    return readJson(path);
  } catch {
    return {};
  }
};

/** Whether a folder is a copy of the plugin itself: its own manifest names it. */
export const isPluginCopy = (dir: string, plugin: string): boolean =>
  manifestIn(join(dir, '.claude-plugin', 'plugin.json')).name === plugin ||
  manifestIn(join(dir, '.antigravity-plugin', 'plugin.json')).name === plugin;

/** Whether a folder is a copy of the plugin, or a marketplace that lists it beside whatever else it holds. */
export const holdsPlugin = (dir: string, plugin: string): boolean => {
  const listed = (catalog: Json): boolean =>
    Array.isArray(catalog.plugins) && catalog.plugins.some((entry) => isRecord(entry) && entry.name === plugin);
  return (
    isPluginCopy(dir, plugin) ||
    listed(manifestIn(join(dir, '.claude-plugin', 'marketplace.json'))) ||
    listed(manifestIn(join(dir, '.agents', 'plugins', 'marketplace.json')))
  );
};

/** The agent a path names, when it is one of this machine's agents. */
export const homeNamed = (machine: Machine, path: string): string | undefined =>
  machine.homes.find((home) => samePath(home, resolvedPath(resolve(path)), machine.dirs.platform));

/** The agent a path sits in, when it sits in one. */
export const homeHolding = (machine: Machine, path: string): string | undefined =>
  machine.homes.find((home) => isInside(resolvedPath(resolve(path)), home, machine.dirs.platform));

/** A path quoted for the shell the guide runs on: single quotes in both, escaped each one's way. */
export const quoted = (path: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? `'${path.replaceAll("'", "''")}'` : `'${path.replaceAll("'", "'\\''")}'`;

export const deleteCommand = (path: string, platform: NodeJS.Platform): string =>
  platform === 'win32'
    ? `Remove-Item -Recurse -Force -LiteralPath ${quoted(path, platform)}`
    : `rm -rf ${quoted(path, platform)}`;

/** Removes a folder only when it is empty, so a history someone kept survives. */
export const deleteEmptyCommand = (path: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? `[System.IO.Directory]::Delete(${quoted(path, platform)})` : `rmdir ${quoted(path, platform)}`;

export const inFolder = (folder: string, command: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? `cd ${quoted(folder, platform)} && ${command}` : `( cd ${quoted(folder, platform)} && ${command} )`;

/** A host's own copies of the plugin, one per marketplace, under its plugin cache. */
export const cachedCopies = (
  machine: Machine,
  { cache, area, id, why }: { cache: string; area: string; id: string; why: string }
): FootprintItem[] =>
  listDirs(cache)
    .map((marketplace) => ({ marketplace, folder: join(cache, marketplace, machine.plugin) }))
    .filter(({ folder }) => existsSync(folder))
    .map(({ marketplace, folder }) => ({
      id: `${id}:${marketplace}`,
      group: GROUPS.SHARED,
      area,
      title: `Its copy of the plugin, from ${marketplace}`,
      why,
      path: folder,
      removal: { kind: 'command', commands: [deleteCommand(folder, machine.dirs.platform)] }
    }));
