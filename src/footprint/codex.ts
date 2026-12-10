/**
 * What Codex holds of AgentLayer: each agent's trust entries, the plugin and its marketplace, Codex's copies of it,
 * and the user-level settings the setup recommended.
 */
import { basename, join } from 'node:path';
import { isRecord } from '@/shared/json-block';
import { listDirs } from '@/shared/text';
import { PUBLISHED } from '@/upgrade/registration';
import {
  codexRecommendations,
  lookup,
  PROFILE,
  ruleJustification,
  type Recommendation
} from '../../skills/init/scripts/codex-recommended';
import { holdsPlugin } from './claude';
import {
  deleteCommand,
  exists,
  GROUPS,
  homeNamed,
  readJson,
  readLines,
  readToml,
  type FootprintItem,
  type Json,
  type Machine
} from './items';

const AREA = 'Codex';

/** The folder whose `.codex/hooks.json` a hook-trust key names. */
const HOOK_KEY = /^(.*)[\\/]\.codex[\\/]hooks\.json:/;

const tableHeader = (path: string[]): string =>
  `[${path.map((key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key))).join('.')}]`;

const DELETE_TABLES =
  'Delete each of these tables from the file: its [header] line and every line under it, up to the next [header].';

const trust = (machine: Machine, configPath: string, config: Json): FootprintItem[] => {
  const state = lookup(config, ['hooks', 'state']);
  const hookKeys = isRecord(state) ? Object.keys(state) : [];
  const projects = Object.keys(isRecord(config.projects) ? config.projects : {});
  const hooked = hookKeys.flatMap((key) => {
    const folder = HOOK_KEY.exec(key)?.[1];
    return folder ? [{ folder, key }] : [];
  });
  const folders = [...new Set([...hooked.map(({ folder }) => folder), ...projects])];
  return folders.flatMap((folder): FootprintItem[] => {
    const home = homeNamed(machine, folder);
    const hooks = hooked.filter((entry) => entry.folder === folder).map(({ key }) => key);
    // A trusted folder with none of the agent's hooks is any project the user trusted in Codex.
    if (!home && hooks.length === 0) {
      return [];
    }
    const lines = [
      ...(projects.includes(folder) ? [tableHeader(['projects', folder])] : []),
      ...hooks.map((key) => tableHeader(['hooks', 'state', key]))
    ];
    return [
      {
        id: `codex-trust:${folder}`,
        group: home ? GROUPS.AGENT : GROUPS.LEFTOVER,
        ...(home && { home }),
        area: AREA,
        title: home ? 'Its folder and hooks, trusted' : `Trust for ${basename(folder)}, an agent that is gone`,
        why: 'Codex reads an agent’s own settings only in a folder it trusts, and runs only the hooks it trusts.',
        path: configPath,
        removal: { kind: 'edit', file: configPath, lines, note: DELETE_TABLES }
      }
    ];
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
  const cache = join(machine.dirs.codex, 'plugins', 'cache');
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
    ...listDirs(cache)
      .map((marketplace) => ({ marketplace, folder: join(cache, marketplace, machine.plugin) }))
      .filter(({ folder }) => exists(folder))
      .map(
        ({ marketplace, folder }): FootprintItem => ({
          id: `codex-cache:${marketplace}`,
          group: GROUPS.SHARED,
          area: AREA,
          title: `Its copy of the plugin, from ${marketplace}`,
          why: 'Codex reads a plugin’s skills from its own copy, one folder per version.',
          path: folder,
          removal: { kind: 'command', commands: [deleteCommand(folder, machine.dirs.platform)] }
        })
      )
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
    .filter((item) => lookup(config, item.path) === item.value);
  const profile =
    config.default_permissions === PROFILE.name &&
    lookup(config, ['permissions', PROFILE.name, 'description']) === PROFILE.description;
  const rulesPath = join(machine.dirs.codex, 'rules', 'default.rules');
  const ownRules = readLines(rulesPath).filter((line) => {
    const said = /^\s*justification = "(.+)",?$/.exec(line)?.[1];
    return said !== undefined && said.endsWith(ruleJustification(''));
  });
  return [
    ...(kept.length > 0
      ? [
          {
            id: 'codex-keys',
            group: GROUPS.PASTED,
            area: AREA,
            title: 'Recommended settings',
            why: 'The setup recommended these for every Codex session: telemetry off, prompts answered by you, the scrollback kept.',
            path: configPath,
            removal: {
              kind: 'edit',
              file: configPath,
              lines: kept.map(keyLine),
              note: 'Delete each of these keys; a key shown after a [table] sits inside that table. They match what the setup recommended, so a value you set yourself is not listed.'
            }
          } satisfies FootprintItem
        ]
      : []),
    ...(profile
      ? [
          {
            id: 'codex-profile',
            group: GROUPS.PASTED,
            area: AREA,
            title: `The "${PROFILE.name}" permission profile`,
            why: 'The setup recommended it so Codex sessions outside an agent keep away from credentials too.',
            path: configPath,
            removal: {
              kind: 'edit',
              file: configPath,
              lines: [`default_permissions = "${PROFILE.name}"`, tableHeader(['permissions', PROFILE.name])],
              note: `Delete the first line, then the ${tableHeader(['permissions', PROFILE.name])} table and every table whose header starts with [permissions.${PROFILE.name}.`
            }
          } satisfies FootprintItem
        ]
      : []),
    ...(ownRules.length > 0
      ? [
          {
            id: 'codex-rules',
            group: GROUPS.PASTED,
            area: AREA,
            title: 'Recommended command rules',
            why: 'The setup recommended them so Codex asks before the same commands Claude Code asks about.',
            path: rulesPath,
            removal: {
              kind: 'edit',
              file: rulesPath,
              lines: ownRules.map((line) => line.trim()),
              note: 'Delete each prefix_rule( … ) block holding one of these lines. When they are all the file holds, delete the file.'
            }
          } satisfies FootprintItem
        ]
      : [])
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
