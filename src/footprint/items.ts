/**
 * The footprint's vocabulary: what one item AgentLayer left on a machine looks like, how it is removed, and the
 * snapshot of the machine every detector reads. Nothing here writes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isRecord } from '@/shared/json-block';
import { RUNTIME_DIR, recordedPlugin } from '@/shared/naming';
import { isInside, resolvedPath, samePath } from '@/shared/paths';

export const GROUPS = { AGENT: 'agent', SHARED: 'shared', PASTED: 'pasted', LEFTOVER: 'leftover' } as const;
export type Group = (typeof GROUPS)[keyof typeof GROUPS];

/**
 * How an item goes: commands to run in order; lines to delete from a file the user owns (never edited for them);
 * commands whose result can't be checked from here; or the agent's own folder, which is kept unless asked twice.
 */
export type Removal =
  | { kind: 'command'; commands: string[]; note?: string }
  | { kind: 'edit'; file: string; lines: string[]; note: string; alternative?: string }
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

export const readJson = (path: string): Json => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const readToml = (path: string): Json => {
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(path, 'utf-8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const readLines = (path: string): string[] => {
  try {
    return readFileSync(path, 'utf-8').replace(/\r\n/g, '\n').split('\n');
  } catch {
    return [];
  }
};

export const at = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), value);

export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export const isAgentHome = (path: string, plugin: string): boolean =>
  recordedPlugin(join(path, RUNTIME_DIR)) === plugin;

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
  platform === 'win32' ? `Remove-Item -LiteralPath ${quoted(path, platform)}` : `rmdir ${quoted(path, platform)}`;

export const inFolder = (folder: string, command: string, platform: NodeJS.Platform): string =>
  `cd ${quoted(folder, platform)} && ${command}`;

export const exists = (path: string): boolean => existsSync(path);
