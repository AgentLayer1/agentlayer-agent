/**
 * What Codex holds of AgentLayer: each agent's trust entries, the plugin and its marketplace, Codex's copies of it,
 * and the user-level settings the setup recommended.
 */
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { codexAccounts, signOutCommands } from '@/home/codex-account';
import { CODEX_HOOK_COMMAND } from '@/hosts/adapters/codex/host';
import { isRecord, valueAt } from '@/shared/json-block';
import { PUBLISHED } from '@/upgrade/registration';
import { catalogModels, contextWindowKeys } from '../../skills/init/scripts/codex-window';
import {
  cachedCopies,
  deleteCommand,
  GROUPS,
  holdsPlugin,
  homeNamed,
  manifestIn,
  MATCHED_NOTE,
  ownedBy,
  quoted,
  readLines,
  readToml,
  when,
  type FootprintItem,
  type Json,
  type Machine
} from './items';

const AREA = 'Codex';

/** A hook-trust key's parts: the folder whose `.codex/hooks.json` it names, and the handler in it (`session_start:0:0`). */
export const trustKey = (key: string): { folder: string; handler: string } | undefined => {
  const [, folder, handler] = /^(.*)[\\/]\.codex[\\/]hooks\.json:(.*)$/.exec(key) ?? [];
  return folder === undefined || handler === undefined ? undefined : { folder, handler };
};

const tableHeader = (path: string[]): string =>
  `[${path.map((key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key))).join('.')}]`;

const DELETE_TABLES =
  'Delete each of these tables from the file: its [header] line and every line under it, up to the next [header].';

/** How Codex names a hook in its trust key: the event in snake case, then the group's and the handler's positions. */
const hookKey = (event: string, group: number, handler: number): string =>
  `${event.replace(/(?<!^)[A-Z]/g, (letter) => `_${letter}`).toLowerCase()}:${group}:${handler}`;

/** Each handler in a folder's `.codex/hooks.json`, by the name its trust key gives it, and whether it runs ours. */
const hookHandlers = (folder: string): Map<string, boolean> => {
  const events = valueAt(manifestIn(join(folder, '.codex', 'hooks.json')), 'hooks');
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
};

const trust = (machine: Machine, configPath: string, config: Json): FootprintItem[] => {
  const state = valueAt(config, 'hooks', 'state');
  const projects = Object.keys(isRecord(config.projects) ? config.projects : {});
  const hooked = (isRecord(state) ? Object.keys(state) : []).flatMap((key) => {
    const parts = trustKey(key);
    return parts ? [{ ...parts, key }] : [];
  });
  const folders = [...new Set([...hooked.map(({ folder }) => folder), ...projects])];
  return folders.flatMap((folder): FootprintItem[] => {
    const home = homeNamed(machine, folder);
    // Codex records trust for any project's hooks, the user's own included: a key is ours when its handler runs the
    // agent's command. One whose handler is gone is ours in an agent's folder or beside the agent's hooks, and every
    // key is once the folder itself is gone and the trust guards nothing.
    const gone = !existsSync(folder);
    const handlers = hookHandlers(folder);
    const besideOurs = [...handlers.values()].some(Boolean);
    const ownKeys = hooked
      .filter((entry) => entry.folder === folder)
      .filter(({ handler }) => gone || (handlers.get(handler) ?? (home !== undefined || besideOurs)))
      .map(({ key }) => key);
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

interface Setting {
  readonly path: readonly string[];
  readonly value: string | number | boolean;
}

/** The keys earlier releases gave the operator to paste into their own Codex config, whatever their model. */
const PASTED: readonly Setting[] = [
  { path: ['approval_policy'], value: 'on-request' },
  { path: ['approvals_reviewer'], value: 'user' },
  { path: ['check_for_update_on_startup'], value: true },
  { path: ['analytics', 'enabled'], value: false },
  { path: ['feedback', 'enabled'], value: false },
  { path: ['otel', 'exporter'], value: 'none' },
  { path: ['otel', 'metrics_exporter'], value: 'none' },
  { path: ['otel', 'trace_exporter'], value: 'none' },
  { path: ['otel', 'log_user_prompt'], value: false },
  { path: ['tui', 'alternate_screen'], value: 'never' }
];

/** The permission profile they were given beside those. */
const PROFILE = {
  name: 'everyday',
  description: 'Everyday projects: write the workspace, commit, reach the network, never read credentials'
} as const;

/** How each command rule they were given ends its reason, which tells one of ours from their own. */
const RULE_REASON = ' waits for me';

const keyLine = ({ path, value }: Setting): string => {
  const assignment = `${path[path.length - 1]} = ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`;
  return path.length === 1 ? assignment : `${tableHeader(path.slice(0, -1))} ${assignment}`;
};

const settings = (machine: Machine, configPath: string, config: Json): FootprintItem[] => {
  const catalog = catalogModels(join(machine.dirs.codex, 'models_cache.json'));
  const windowKeys = Object.entries(contextWindowKeys(typeof config.model === 'string' ? config.model : '', catalog));
  const kept = [...windowKeys.map(([key, value]): Setting => ({ path: [key], value })), ...PASTED].filter(
    (item) => valueAt(config, ...item.path) === item.value
  );
  const profile =
    config.default_permissions === PROFILE.name &&
    valueAt(config, 'permissions', PROFILE.name, 'description') === PROFILE.description;
  const statusLine = { path: ['tui', 'status_line_provider', 'server'], value: `${machine.plugin}-statusline` };
  const rulesPath = join(machine.dirs.codex, 'rules', 'default.rules');
  const ownRules = readLines(rulesPath).filter((line) => {
    const said = /^\s*justification = "(.+)",?$/.exec(line)?.[1];
    return said !== undefined && said.endsWith(RULE_REASON);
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
        note: `Delete each of these keys; a key shown after a [table] sits inside that table. ${MATCHED_NOTE}`
      }
    }),
    ...when(valueAt(config, ...statusLine.path) === statusLine.value, {
      id: 'codex-statusline',
      group: GROUPS.PASTED,
      area: AREA,
      title: 'The agent’s status line',
      why: 'The setup recommended it for every Codex session, and without the plugin Codex says it is unavailable.',
      path: configPath,
      removal: {
        kind: 'edit',
        lines: [keyLine(statusLine)],
        note: 'Delete that table, its header and both lines, or in Codex run /statusline and choose the default.'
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

/** Signs an account out, then deletes its folder only once that worked, for the shell the guide runs on. */
const signOutAndDelete = (folder: string, platform: NodeJS.Platform): string => {
  const place = quoted(folder, platform);
  const deleted = deleteCommand(folder, platform);
  const commands = signOutCommands(folder).map((command) => command.join(' '));
  return platform === 'win32'
    ? `& { $before = $env:CODEX_HOME; try { $env:CODEX_HOME = ${place}; ${commands.join(' || ')} && ${deleted} } finally { $env:CODEX_HOME = $before } }`
    : `${commands.map((command) => `CODEX_HOME=${place} ${command}`).join(' || ')} && ${deleted}`;
};

/** Each agent's own Codex account, which stays behind when the agent's folder goes, its sign-in in the system's keychain. */
const accounts = (machine: Machine): FootprintItem[] =>
  codexAccounts(machine.dirs.user).map(({ folder, home, inUse }) => {
    const owner = homeNamed(machine, home);
    const agent = owner ? 'this agent' : `${basename(home)}, an agent that is gone`;
    return {
      id: `codex-account:${folder}`,
      ...ownedBy(owner),
      area: AREA,
      title: inUse ? `The Codex account of ${agent}` : `A Codex account not in use, of ${agent}`,
      why: inUse
        ? 'What `agent --codex` starts Codex on: a sign-in, kept in your keychain, and the sessions run on it.'
        : 'It was signed out and taken off the agent, its sessions kept, or its set-up never finished.',
      path: folder,
      removal: inUse
        ? {
            kind: 'command',
            commands: [signOutAndDelete(folder, machine.dirs.platform)],
            note: 'The folder goes only once the sign-out worked. When it fails, unlock your keychain and run it again.'
          }
        : { kind: 'command', commands: [deleteCommand(folder, machine.dirs.platform)] }
    };
  });

export const codexItems = (machine: Machine): FootprintItem[] => {
  const configPath = join(machine.dirs.codex, 'config.toml');
  const config = readToml(configPath);
  return [
    ...accounts(machine),
    ...trust(machine, configPath, config),
    ...plugins(machine, configPath, config),
    ...settings(machine, configPath, config)
  ];
};
