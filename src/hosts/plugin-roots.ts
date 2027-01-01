import { FOLDERS } from '@/config';
import { pluginRoots as antigravityPluginRoots } from '@/hosts/adapters/antigravity/host';
import { codexDataDir } from '@/hosts/adapters/codex/host';
import { callSignal } from '@/shared/call-signal';
import { isRecord } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { existingTarget } from '@/shared/paths';
import { runGroup } from '@/shared/process-group';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LISTING_TIMEOUT_MS = 10_000;

const textOf = (record: Record<string, unknown>, key: string): string => {
  const field = record[key];
  return typeof field === 'string' ? field : '';
};

const listing = async (command: string[]): Promise<string> =>
  (await runGroup(command, { cwd: FOLDERS.HOME, timeoutMs: LISTING_TIMEOUT_MS, signal: callSignal() })).stdout;

// Claude Code's listing reports `enabled` for the folder it runs in, so it runs in the home.
const claudePluginRoots = async (): Promise<string[]> => {
  try {
    const copies: unknown = JSON.parse(await listing(['claude', 'plugin', 'list', '--json']));
    const home = existingTarget(FOLDERS.HOME);
    const self = `${pluginName()}@`;
    return (Array.isArray(copies) ? copies : [])
      .filter(isRecord)
      .filter(
        (copy) =>
          copy.enabled === true &&
          !textOf(copy, 'id').startsWith(self) &&
          (copy.scope === 'user' || existingTarget(textOf(copy, 'projectPath')) === home)
      )
      .map((copy) => textOf(copy, 'readFromFolder') || textOf(copy, 'installPath'))
      .filter(Boolean);
  } catch {
    return [];
  }
};

const tomlAt = (path: string): Record<string, unknown> => {
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(path, 'utf-8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const tableOf = (config: Record<string, unknown>, key: string): Record<string, unknown> => {
  const table = config[key];
  return isRecord(table) ? table : {};
};

/** A plugin's folder in a local marketplace, which names it in its manifest, relative to itself. */
export const localPluginPath = (marketplace: string, name: string): string | null => {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(resolve(marketplace, '.agents', 'plugins', 'marketplace.json'), 'utf-8')
    );
    const entry = (isRecord(manifest) && Array.isArray(manifest.plugins) ? manifest.plugins : [])
      .filter(isRecord)
      .find((plugin) => plugin.name === name);
    const path = entry && isRecord(entry.source) ? textOf(entry.source, 'path') : '';
    return path ? resolve(marketplace, path) : null;
  } catch {
    return null;
  }
};

/** Where the operator's Codex keeps the plugins it fetched, `<marketplace>/<plugin>/<version>`. */
export const codexPluginCache = (): string => resolve(codexDataDir(), 'plugins', 'cache');

// Codex's own copy of a plugin from any other marketplace: the newest version it cached.
const cachedPluginPath = (marketplace: string, name: string): string | null => {
  const folder = resolve(codexPluginCache(), marketplace, name);
  const versions = existsSync(folder)
    ? readdirSync(folder).toSorted((first, second) => first.localeCompare(second, 'en', { numeric: true }))
    : [];
  const newest = versions.at(-1);
  return newest ? resolve(folder, newest) : null;
};

// Codex's enabled plugins, read from its config files (the user's, then the home's) and its plugin cache. Never through
// `codex plugin list`, which reaches Codex's servers every time it runs.
const codexPluginRoots = (): string[] => {
  const configs = [
    tomlAt(resolve(codexDataDir(), 'config.toml')),
    tomlAt(resolve(FOLDERS.HOME, '.codex', 'config.toml'))
  ];
  const plugins = Object.assign({}, ...configs.map((config) => tableOf(config, 'plugins')));
  const marketplaces = Object.assign({}, ...configs.map((config) => tableOf(config, 'marketplaces')));
  const self = `${pluginName()}@`;
  return Object.entries(plugins).flatMap(([id, entry]) => {
    const [name, marketplace] = id.split('@');
    if (!isRecord(entry) || entry.enabled !== true || id.startsWith(self) || !name || !marketplace) {
      return [];
    }
    const source = marketplaces[marketplace];
    const local =
      isRecord(source) && source.source_type === 'local' && typeof source.source === 'string'
        ? localPluginPath(source.source, name)
        : null;
    const path = local ?? cachedPluginPath(marketplace, name);
    return path ? [path] : [];
  });
};

/**
 * The folders of every other plugin enabled for this home, on every host installed here, this plugin left out. A team
 * plugin lends its `extensions/<kind>/` from here, whichever host runs the session; a host that isn't installed lends none.
 */
export const otherPluginRoots = async (): Promise<string[]> => {
  const [claude, codex, antigravity] = await Promise.all([
    claudePluginRoots(),
    codexPluginRoots(),
    antigravityPluginRoots(() => listing(['agy', 'plugin', 'list', '--json']))
  ]);
  const self = existingTarget(FOLDERS.ROOT);
  const roots = [...claude, ...codex, ...antigravity].map(existingTarget).filter((root) => root !== self);
  return [...new Set(roots)];
};
