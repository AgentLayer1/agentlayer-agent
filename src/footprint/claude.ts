/**
 * What Claude Code holds of AgentLayer: the installs, the marketplaces they come from, its copies of the plugin, and
 * the settings the setup had pasted into its user-level settings.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isRecord, stringsOf } from '@/shared/json-block';
import { PUBLISHED } from '@/upgrade/registration';
import { fencedJsonAfter } from '../../skills/init/scripts/fenced-json';
import {
  at,
  cachedCopies,
  GROUPS,
  holdsPlugin,
  homeNamed,
  inFolder,
  ownedBy,
  readJson,
  when,
  type FootprintItem,
  type Machine
} from './items';

const AREA = 'Claude Code';
const AGENT_HOMES = 'Agent homes:';
const AUTO_MODE_ANCHOR = '### Offer the auto-mode knowledge-base exception';

/** The folders auto mode's "Agent homes:" entry lists, before its explanation; none for any other entry. */
export const listedHomes = (entry: string, user: string): string[] =>
  entry.startsWith(AGENT_HOMES)
    ? (entry.slice(AGENT_HOMES.length).split(' — ')[0] ?? '')
        .split(/,|\s+and\s+/)
        .map((path) => path.trim())
        .filter(Boolean)
        .map((path) => resolve(path === '~' ? user : path.startsWith('~/') ? join(user, path.slice(2)) : path))
    : [];

/** Claude Code's marketplaces that carry this plugin, by name, with the folder each reads. */
export const claudeMarketplaces = (machine: Machine): { name: string; folder: string }[] => {
  const known = readJson(join(machine.dirs.claude, 'plugins', 'known_marketplaces.json'));
  return Object.entries(known).flatMap(([name, entry]) => {
    const source = isRecord(entry) && isRecord(entry.source) ? entry.source : {};
    const repo = typeof source.repo === 'string' ? source.repo : '';
    const path = source.source === 'directory' && typeof source.path === 'string' ? source.path : undefined;
    const ours =
      name === PUBLISHED.name ||
      repo === PUBLISHED.repo ||
      PUBLISHED.retired.includes(repo) ||
      (path !== undefined && holdsPlugin(path, machine.plugin));
    return ours ? [{ name, folder: path ?? join(machine.dirs.claude, 'plugins', 'marketplaces', name) }] : [];
  });
};

const installs = (machine: Machine): FootprintItem[] => {
  const { platform } = machine.dirs;
  const path = join(machine.dirs.claude, 'plugins', 'installed_plugins.json');
  const installed = readJson(path).plugins;
  return Object.entries(isRecord(installed) ? installed : {})
    .filter(([id]) => id.startsWith(`${machine.plugin}@`))
    .flatMap(([id, entries]) =>
      (Array.isArray(entries) ? entries : []).filter(isRecord).map((entry): FootprintItem => {
        const scope = typeof entry.scope === 'string' ? entry.scope : 'user';
        const folder = typeof entry.projectPath === 'string' ? entry.projectPath : undefined;
        const uninstall = `claude plugin uninstall ${id} -s ${scope}`;
        if (scope === 'user' || folder === undefined) {
          return {
            id: `claude-install:${id}:${scope}`,
            group: GROUPS.SHARED,
            area: AREA,
            title: 'The plugin, installed for every folder',
            why: 'Loads AgentLayer in every Claude Code session on this machine.',
            path,
            removal: { kind: 'command', commands: [uninstall] }
          };
        }
        const home = homeNamed(machine, folder);
        return {
          id: `claude-install:${id}:${folder}`,
          ...ownedBy(home),
          area: AREA,
          title: home ? 'The plugin, installed for its folder' : `The plugin, installed for ${folder}`,
          why: home
            ? 'Loads AgentLayer when Claude Code starts in this agent’s folder.'
            : 'Loads AgentLayer when Claude Code starts in a folder that is no agent.',
          path,
          removal: {
            kind: 'command',
            commands: [inFolder(folder, uninstall, platform)],
            ...(!existsSync(folder) && {
              note: 'That folder is gone, and Claude Code only removes the record from inside it: create the folder, run the line, then delete the folder again.'
            })
          }
        };
      })
    );
};

const marketplaces = (machine: Machine): FootprintItem[] =>
  claudeMarketplaces(machine).map(({ name, folder }) => ({
    id: `claude-marketplace:${name}`,
    group: GROUPS.SHARED,
    area: AREA,
    title: `The ${name} marketplace`,
    why: 'Where Claude Code installs and updates the plugin from.',
    path: folder,
    removal: { kind: 'command', commands: [`claude plugin marketplace remove ${name}`] }
  }));

interface AutoModeBlock {
  permissions: { defaultMode: string };
  autoMode: { environment: string[]; allow: string[]; soft_deny: string[] };
}

/** A rule or entry by its leading name, as `automode-block.ts` matches them: "Agent Knowledge Base", "Identity File Replacement". */
const nameOf = (text: string): string => text.split(/[:[]/)[0]?.trim() ?? '';

const EDIT_JSON =
  'Delete each of these from the file, a whole string from the list named before it; keep the rest of each list.';

/** The settings the setup had pasted into the user-level Claude Code settings: the auto-mode block and a home pin. */
const userSettings = (machine: Machine): FootprintItem[] => {
  const { dirs } = machine;
  const settingsPath = join(dirs.claude, 'settings.json');
  const settings = readJson(settingsPath);
  const block = fencedJsonAfter<AutoModeBlock>(
    readFileSync(join(dirs.plugin, 'skills', 'init', 'references', 'playbooks', 'settings.md'), 'utf-8'),
    AUTO_MODE_ANCHOR
  );
  const environment = stringsOf(at(settings, 'autoMode', 'environment'));
  const ownEntries = new Set(block.autoMode.environment.filter((entry) => entry !== '$defaults').map(nameOf));
  const namedEntries = environment.filter((entry) => !entry.startsWith(AGENT_HOMES) && ownEntries.has(nameOf(entry)));
  const listed = [...new Set(environment.flatMap((entry) => listedHomes(entry, dirs.user)))];
  const naming = (folder: string): string[] =>
    namedEntries
      .filter((entry) => entry.includes(folder))
      .map((entry) => `autoMode.environment: the entry starting "${nameOf(entry)}" that names ${folder}`);
  const homeItems = listed.map((folder): FootprintItem => {
    const home = homeNamed(machine, folder);
    return {
      id: `automode-home:${folder}`,
      ...ownedBy(home),
      area: AREA,
      title: home ? 'In auto mode’s list of agents' : `${basename(folder)}, an agent that is gone, in auto mode’s list`,
      why: 'Auto mode’s custom rules treat a session as an agent’s only when this entry names its folder.',
      path: settingsPath,
      removal: {
        kind: 'edit',
        file: settingsPath,
        lines: [`autoMode.environment: the path ${folder} in the entry starting "${AGENT_HOMES}"`, ...naming(folder)],
        note: 'Take the path out of that entry and keep the other paths; when it is the only one, delete the whole entry.'
      }
    };
  });
  const rules = (['allow', 'soft_deny'] as const).flatMap((list) => {
    const own = new Set(block.autoMode[list].filter((rule) => rule !== '$defaults').map(nameOf));
    return stringsOf(at(settings, 'autoMode', list))
      .filter((rule) => own.has(nameOf(rule)))
      .map((rule) => `autoMode.${list}: the string starting "${nameOf(rule)}"`);
  });
  const generic = namedEntries
    .filter((entry) => !listed.some((folder) => entry.includes(folder)))
    .map((entry) => `autoMode.environment: the string starting "${nameOf(entry)}"`);
  const mode = at(settings, 'permissions', 'defaultMode') === block.permissions.defaultMode;
  const pin = at(settings, 'env', 'AGENT_HOME');
  const pinned = typeof pin === 'string' ? resolve(pin) : undefined;
  const pinHome = pinned ? homeNamed(machine, pinned) : undefined;
  return [
    ...homeItems,
    ...when(pinned !== undefined, {
      id: `home-pin:${pinned}`,
      ...ownedBy(pinHome),
      area: AREA,
      title: pinHome ? 'Every session pinned to this agent' : `Every session pinned to ${pinned}, which is gone`,
      why: 'Makes every Claude Code session on this machine run as this agent, wherever it starts.',
      path: settingsPath,
      removal: {
        kind: 'edit',
        file: settingsPath,
        lines: [`env: "AGENT_HOME": ${JSON.stringify(pin)}`],
        note: 'Delete this key from env.'
      }
    }),
    ...when(rules.length + generic.length > 0, {
      id: 'automode-rules',
      group: GROUPS.PASTED,
      area: AREA,
      title: 'Auto-mode rules for agents',
      why: 'The setup recommended them so auto mode lets an agent write its own memory and stops it pushing without you.',
      path: settingsPath,
      removal: {
        kind: 'edit',
        file: settingsPath,
        lines: [
          ...(mode ? [`permissions.defaultMode: ${JSON.stringify(block.permissions.defaultMode)}`] : []),
          ...generic,
          ...rules
        ],
        note: EDIT_JSON,
        alternative:
          'claude auto-mode reset removes the whole autoMode section instead, rules you wrote yourself included.'
      }
    })
  ];
};

export const claudeItems = (machine: Machine): FootprintItem[] => [
  ...installs(machine),
  ...userSettings(machine),
  ...marketplaces(machine),
  ...cachedCopies(machine, {
    cache: join(machine.dirs.claude, 'plugins', 'cache'),
    area: AREA,
    id: 'claude-cache',
    why: 'Claude Code runs an installed plugin from its own copy, one folder per version.'
  })
];
