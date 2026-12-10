/**
 * What Antigravity holds of AgentLayer: the manifest entry that loads a checkout, an installed copy, and the CLI
 * settings the setup recommended, each agent's own rules apart from the ones every session shares.
 */
import { basename, join } from 'node:path';
import { readMergedSettings } from '@/home/settings-scope';
import { sandboxWritesOf, workRootsOf } from '@/home/work-roots';
import { entriesOf } from '@/hosts/antigravity';
import { isInside, resolvedPath } from '@/shared/paths';
import { commandCliPath } from '@/statusline/setting';
import { recommendedRules } from '../../skills/init/scripts/antigravity-user-config';
import { holdsPlugin } from './claude';
import { at, exists, GROUPS, homeHolding, readJson, strings, type FootprintItem, type Machine } from './items';

const AREA = 'Antigravity';
const LISTS = ['allow', 'ask', 'deny'] as const;
type List = (typeof LISTS)[number];

interface Rule {
  list: List;
  rule: string;
}

const PATH_RULE = /^(?:read_file|write_file)\((.+)\)$/;

const pathOf = (rule: string): string | undefined => PATH_RULE.exec(rule)?.[1];

const ruleLine = ({ list, rule }: Rule): string => `permissions.${list}: ${rule}`;

const EDIT_NOTE =
  'Delete each of these: a rule from the list named before it (permissions.deny, and so on), a key together with its value.';

const isCheckout = (folder: string, plugin: string): boolean =>
  readJson(join(folder, '.antigravity-plugin', 'plugin.json')).name === plugin || holdsPlugin(folder, plugin);

export const antigravityItems = (machine: Machine): FootprintItem[] => {
  const { dirs, plugin } = machine;
  const manifestPath = join(dirs.gemini, 'config', 'plugins.json');
  const settingsPath = join(dirs.gemini, 'antigravity-cli', 'settings.json');
  const copy = join(dirs.gemini, 'config', 'plugins', plugin);
  const manifest = readJson(manifestPath);
  const settings = readJson(settingsPath);
  const claudeUser = readJson(join(dirs.claude, 'settings.json'));
  const checkouts = entriesOf(manifest).filter((folder) => isCheckout(folder, plugin));
  const have: Rule[] = LISTS.flatMap((list) =>
    strings(at(settings, 'permissions', list)).map((rule) => ({ list, rule }))
  );
  // The per-file denies the note derives from a walk of the agent's folders: only the ones these settings name matter.
  const ruleFiles = (root: string): string[] =>
    have.flatMap(({ rule }) => pathOf(rule) ?? []).filter((path) => isInside(path, root, dirs.platform));
  const agents = machine.homes.map((home) => {
    const claudeHome = readMergedSettings(home).merged;
    const codeRoots = workRootsOf(home, claudeHome).map(resolvedPath);
    return {
      home,
      // The folders this agent works in: its own, its code, and what its sandbox writes (its history among them).
      roots: [home, ...codeRoots, ...sandboxWritesOf(claudeHome)].map(resolvedPath),
      rules: recommendedRules({
        home: resolvedPath(home),
        checkout: resolvedPath(checkouts[0] ?? dirs.plugin),
        manifest,
        settings,
        claudeUser,
        codeRoots,
        claudeHome,
        filesUnder: ruleFiles,
        platform: dirs.platform
      })
    };
  });
  const wanted = (list: List): Set<string> => new Set(agents.flatMap(({ rules }) => rules[list]));
  const ours = have.filter(({ list, rule }) => wanted(list).has(rule));
  /** The one agent whose folders a rule names; a rule about folders two agents work in belongs to neither. */
  const ownerOf = ({ rule }: Rule): string | undefined => {
    const path = pathOf(rule);
    const owners =
      path === undefined
        ? []
        : agents.filter(({ roots }) => roots.some((root) => isInside(resolvedPath(path), root, dirs.platform)));
    return owners.length === 1 ? owners[0]?.home : undefined;
  };
  // An agent that's gone leaves its secrets deny behind, which names the folder it was in.
  const goneHomes = have
    .flatMap(({ rule }) => /^read_file\((.+)[\\/]\.state[\\/]secrets\)$/.exec(rule)?.[1] ?? [])
    .filter((folder) => homeHolding(machine, folder) === undefined);
  const leftOf = (folder: string): Rule[] =>
    have.filter(({ rule }) => {
      const path = pathOf(rule);
      return path !== undefined && isInside(path, folder, dirs.platform);
    });
  const statusLine = at(settings, 'statusLine', 'command');
  const shared = [
    ...(at(settings, 'enableTerminalSandbox') === true ? ['"enableTerminalSandbox": true'] : []),
    ...(typeof statusLine === 'string' && commandCliPath(statusLine) !== undefined
      ? [`"statusLine": the command ${statusLine}`]
      : []),
    ...ours.filter((rule) => ownerOf(rule) === undefined).map(ruleLine)
  ];
  return [
    ...machine.homes.flatMap((home): FootprintItem[] => {
      const rules = ours.filter((rule) => ownerOf(rule) === home);
      return rules.length === 0
        ? []
        : [
            {
              id: `antigravity-rules:${home}`,
              group: GROUPS.AGENT,
              home,
              area: AREA,
              title: 'Permission rules for its folders',
              why: 'Antigravity keeps permission rules only in its user settings, so the guards for this agent’s own folders live there.',
              path: settingsPath,
              removal: { kind: 'edit', file: settingsPath, lines: rules.map(ruleLine), note: EDIT_NOTE }
            }
          ];
    }),
    ...[...new Set(goneHomes)].map(
      (folder): FootprintItem => ({
        id: `antigravity-rules:${folder}`,
        group: GROUPS.LEFTOVER,
        area: AREA,
        title: `Permission rules for ${basename(folder)}, an agent that is gone`,
        why: 'Rules the setup recommended for an agent that has since been removed or moved.',
        path: settingsPath,
        removal: { kind: 'edit', file: settingsPath, lines: leftOf(folder).map(ruleLine), note: EDIT_NOTE }
      })
    ),
    ...checkouts.map(
      (folder): FootprintItem => ({
        id: `antigravity-manifest:${folder}`,
        group: GROUPS.SHARED,
        area: AREA,
        title: 'The entry that loads the plugin',
        why: 'Antigravity loads the plugin in place, from the folder this entry names, in every workspace.',
        path: manifestPath,
        removal: {
          kind: 'edit',
          file: manifestPath,
          lines: [JSON.stringify({ path: folder })],
          note: 'Delete this entry from the entries list.'
        }
      })
    ),
    ...(exists(copy)
      ? [
          {
            id: 'antigravity-copy',
            group: GROUPS.SHARED,
            area: AREA,
            title: 'An installed copy of the plugin',
            why: 'A copy Antigravity installed itself, beside or instead of the checkout.',
            path: copy,
            removal: { kind: 'command', commands: [`agy plugin uninstall ${plugin}`] }
          } satisfies FootprintItem
        ]
      : []),
    ...(shared.length > 0
      ? [
          {
            id: 'antigravity-settings',
            group: GROUPS.PASTED,
            area: AREA,
            title: 'Recommended settings',
            why: 'The setup recommended these for every Antigravity session: the terminal sandbox on, your Claude Code denies, the status line.',
            path: settingsPath,
            removal: { kind: 'edit', file: settingsPath, lines: shared, note: EDIT_NOTE }
          } satisfies FootprintItem
        ]
      : [])
  ];
};
