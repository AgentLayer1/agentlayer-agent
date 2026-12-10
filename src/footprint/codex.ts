/**
 * What Codex holds of AgentLayer: each agent's trust entries, the plugin and its marketplace, Codex's copies of it,
 * and the user-level settings the setup recommended.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CODEX_HOOK_COMMAND } from '@/hosts/codex';
import { isRecord, valueAt } from '@/shared/json-block';
import { PUBLISHED } from '@/upgrade/registration';
import {
  codexRecommendations,
  PROFILE,
  ruleJustification,
  type Recommendation
} from '../../skills/init/scripts/codex-recommended';
import {
  cachedCopies,
  GROUPS,
  holdsPlugin,
  homeNamed,
  ownedBy,
  readJson,
  readLines,
  readToml,
  when,
  type FootprintItem,
  type Json,
  type Machine
} from './items';

const AREA = 'Codex';

/** The folder whose `.codex/hooks.json` a hook-trust key names, when it names one. */
export const hookFolder = (key: string): string | undefined => /^(.*)[\\/]\.codex[\\/]hooks\.json:/.exec(key)?.[1];

const tableHeader = (path: string[]): string =>
  `[${path.map((key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key))).join('.')}]`;

const DELETE_TABLES =
  'Delete each of these tables from the file: its [header] line and every line under it, up to the next [header].';

const HOOK_FILE = 'hooks.json:';

/** A trust key's ending, which names one handler in the file: `session_start:0:0`. */
const handlerOf = (key: string): string => key.slice(key.lastIndexOf(HOOK_FILE) + HOOK_FILE.length);

/** How Codex names a hook in its trust key: the event in snake case, then the group's and the handler's positions. */
const hookKey = (event: string, group: number, handler: number): string =>
  `${event.replace(/(?<!^)[A-Z]/g, (letter) => `_${letter}`).toLowerCase()}:${group}:${handler}`;

/**
 * Each handler in a folder's `.codex/hooks.json`, by its trust key's ending, and whether it runs the agent's command;
 * undefined when the file is missing or won't parse.
 */
const hookHandlers = (folder: string): Map<string, boolean> | undefined => {
  try {
    const events = valueAt(JSON.parse(readFileSync(join(folder, '.codex', 'hooks.json'), 'utf-8')), 'hooks');
    return new Map(
      Object.entries(isRecord(events) ? events : {}).flatMap(([event, groups]) =>
        (Array.isArray(groups) ? groups : []).flatMap((group, groupIndex) => {
          const handlers = valueAt(group, 'hooks');
          return (Array.isArray(handlers) ? handlers : []).map((handler, handlerIndex): [string, boolean] => {
            const command = valueAt(handler, 'command');
            return [
              hookKey(event, groupIndex, handlerIndex),
              typeof command === 'string' && CODEX_HOOK_COMMAND.test(command)
            ];
          });
        })
      )
    );
  } catch {
    return undefined;
  }
};

const trust = (machine: Machine, configPath: string, config: Json): FootprintItem[] => {
  const state = valueAt(config, 'hooks', 'state');
  const projects = Object.keys(isRecord(config.projects) ? config.projects : {});
  const hooked = (isRecord(state) ? Object.keys(state) : []).flatMap((key) => {
    const folder = hookFolder(key);
    return folder ? [{ folder, key }] : [];
  });
  const folders = [...new Set([...hooked.map(({ folder }) => folder), ...projects])];
  return folders.flatMap((folder): FootprintItem[] => {
    const home = homeNamed(machine, folder);
    const hooks = hooked.filter((entry) => entry.folder === folder).map(({ key }) => key);
    // Codex records trust for any project's hooks, the user's own included: a key is ours when its handler runs the
    // agent's command. One whose handler is gone is ours in an agent's folder or beside the agent's hooks, and every
    // key is once the folder itself is gone and the trust guards nothing.
    const gone = !existsSync(folder);
    const handlers = gone ? undefined : hookHandlers(folder);
    const besideOurs = [...(handlers?.values() ?? [])].some(Boolean);
    const ownKeys = hooks.filter(
      (key) => gone || (handlers?.get(handlerOf(key)) ?? (home !== undefined || besideOurs))
    );
    const lines = [
      ...(projects.includes(folder) && (home !== undefined || ownKeys.length > 0)
        ? [tableHeader(['projects', folder])]
        : []),
      ...ownKeys.map((key) => tableHeader(['hooks', 'state', key]))
    ];
    const title = home
      ? 'Its folder and hooks, trusted'
      : `Trust for ${basename(folder)}, ${gone ? 'a folder that is gone' : 'an agent that is gone'}`;
    return when(lines.length > 0, {
      id: `codex-trust:${folder}`,
      ...ownedBy(home),
      area: AREA,
      title,
      why: 'Codex reads an agent’s own settings only in a folder it trusts, and runs only the hooks it trusts.',
      path: configPath,
      removal: { kind: 'edit', lines, note: DELETE_TABLES }
    });
  });
};

const plugins = (machine: Machine, configPath: string, config: Json): FootprintItem[] => {
  const ids = Object.keys(isRecord(config.plugins) ? config.plugins : {}).filter((id) =>
    id.startsWith(`${machine.plugin}@`)
  );
  const marketplaces = Object.entries(isRecord(config.marketplaces) ? config.marketplaces : {}).filter(
    ([name, entry]) => {
      const source = isRecord(entry) && typeof entry.source === 'string' ? entry.source : '';
      return (
        name === PUBLISHED.name ||
        ids.includes(`${machine.plugin}@${name}`) ||
        source.includes(PUBLISHED.repo) ||
        (source !== '' && holdsPlugin(source, machine.plugin))
      );
    }
  );
  return [
    ...ids.map(
      (id): FootprintItem => ({
        id: `codex-plugin:${id}`,
        group: GROUPS.SHARED,
        area: AREA,
        title: `The plugin (${id})`,
        why: 'Gives Codex sessions the plugin’s skills.',
        path: configPath,
        removal: { kind: 'command', commands: [`codex plugin remove ${id}`] }
      })
    ),
    ...marketplaces.map(
      ([name]): FootprintItem => ({
        id: `codex-marketplace:${name}`,
        group: GROUPS.SHARED,
        area: AREA,
        title: `The ${name} marketplace`,
        why: 'Where Codex installs the plugin from.',
        path: configPath,
        removal: { kind: 'command', commands: [`codex plugin marketplace remove ${name}`] }
      })
    ),
    ...cachedCopies(machine, {
      cache: join(machine.dirs.codex, 'plugins', 'cache'),
      area: AREA,
      id: 'codex-cache',
      why: 'Codex reads a plugin’s skills from its own copy, one folder per version.'
    })
  ];
};

const keyLine = ({ path, value }: Recommendation): string => {
  const assignment = `${path[path.length - 1]} = ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`;
  return path.length === 1 ? assignment : `${tableHeader(path.slice(0, -1))} ${assignment}`;
};

const settings = (machine: Machine, configPath: string, config: Json): FootprintItem[] => {
  const catalog = readJson(join(machine.dirs.codex, 'models_cache.json')).models;
  const kept = codexRecommendations(
    machine.homes[0] ?? machine.dirs.user,
    config,
    Array.isArray(catalog) ? catalog : []
  )
    .filter(({ path }) => path[0] !== 'projects')
    .filter((item) => valueAt(config, ...item.path) === item.value);
  const profile =
    config.default_permissions === PROFILE.name &&
    valueAt(config, 'permissions', PROFILE.name, 'description') === PROFILE.description;
  const rulesPath = join(machine.dirs.codex, 'rules', 'default.rules');
  const ownRules = readLines(rulesPath).filter((line) => {
    const said = /^\s*justification = "(.+)",?$/.exec(line)?.[1];
    return said !== undefined && said.endsWith(ruleJustification(''));
  });
  return [
    ...when(kept.length > 0, {
      id: 'codex-keys',
      group: GROUPS.PASTED,
      area: AREA,
      title: 'Recommended settings',
      why: 'The setup recommended these for every Codex session: telemetry off, prompts answered by you, the scrollback kept.',
      path: configPath,
      removal: {
        kind: 'edit',
        lines: kept.map(keyLine),
        note: 'Delete each of these keys; a key shown after a [table] sits inside that table. They are listed because they match what the setup recommended: one you had set yourself before is yours, so keep it.'
      }
    }),
    ...when(profile, {
      id: 'codex-profile',
      group: GROUPS.PASTED,
      area: AREA,
      title: `The "${PROFILE.name}" permission profile`,
      why: 'The setup recommended it so Codex sessions outside an agent keep away from credentials too.',
      path: configPath,
      removal: {
        kind: 'edit',
        lines: [`default_permissions = "${PROFILE.name}"`, tableHeader(['permissions', PROFILE.name])],
        note: `Delete the first line, then the ${tableHeader(['permissions', PROFILE.name])} table and every table whose header starts with [permissions.${PROFILE.name}. A line you added under them is yours: to keep it, move it to a profile of your own first.`
      }
    }),
    ...when(ownRules.length > 0, {
      id: 'codex-rules',
      group: GROUPS.PASTED,
      area: AREA,
      title: 'Recommended command rules',
      why: 'The setup recommended them so Codex asks before the same commands Claude Code asks about.',
      path: rulesPath,
      removal: {
        kind: 'edit',
        lines: ownRules.map((line) => line.trim()),
        note: 'Delete each prefix_rule( … ) block holding one of these lines. When they are all the file holds, delete the file.'
      }
    })
  ];
};

export const codexItems = (machine: Machine): FootprintItem[] => {
  const configPath = join(machine.dirs.codex, 'config.toml');
  const config = readToml(configPath);
  return [
    ...trust(machine, configPath, config),
    ...plugins(machine, configPath, config),
    ...settings(machine, configPath, config)
  ];
};
