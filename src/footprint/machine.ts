/**
 * What AgentLayer leaves on the machine outside the host CLIs: the history folders, what each workstation keeps, a shell
 * function, helpdesk downloads, Xcode's folder grant, the plugin's own folders, and each agent's
 * folder itself.
 */
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { downloadsFolder } from '@/helpdesk/download';
import { boundHome, linkTarget, ownsHome, recordedGitDir } from '@/home/git-dir-record';
import { entriesOf } from '@/hosts/adapters/antigravity/host';
import { agentFunctions } from '@/hosts/adapters/claude/launcher';
import { isRecord } from '@/shared/json-block';
import { isInside, resolvedPath, samePath } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { countOf } from '@/shared/utils';
import { WORKSTATIONS } from '@/workstations/registry';
import { rosterIn } from '@/workstations/sidebar/roster';
import { claudeMarketplaces } from './claude';
import {
  deleteCommand,
  deleteEmptyCommand,
  GROUPS,
  isPluginCopy,
  readJson,
  readToml,
  when,
  type FootprintItem,
  type Machine
} from './items';

const history = (machine: Machine): FootprintItem[] => {
  const { dirs, plugin } = machine;
  const root = join(dirs.state, plugin);
  // Where a home's history lives when it isn't inside the home: the folder its settings record, else its .git link's.
  const histories = machine.homes.map((home) => {
    const pointed = linkTarget(home);
    const recorded = recordedGitDir(home);
    return { home, pointed, folder: recorded === null ? pointed : resolve(home, recorded) };
  });
  const kept = histories.flatMap(({ folder }) => folder ?? []);
  const own = histories.flatMap(({ home, pointed, folder }): FootprintItem[] => {
    // A .git file is also how git marks a worktree or a submodule: only a history stamped for this agent is ours, and
    // its pointer only while it points there.
    if (folder === null || !existsSync(folder) || !ownsHome(folder, home)) {
      return [];
    }
    const paths = [
      folder,
      ...(pointed !== null && samePath(resolvedPath(pointed), resolvedPath(folder), dirs.platform)
        ? [join(home, '.git')]
        : [])
    ];
    return [
      {
        id: `history:${home}`,
        group: GROUPS.AGENT,
        home,
        area: 'History',
        title: 'Its history, kept outside the folder',
        why: 'A cloud-synced agent keeps its history outside its folder, where no sync service touches it, and a one-line .git file in the folder points there.',
        path: folder,
        removal: { kind: 'command', commands: paths.map((path) => deleteCommand(path, dirs.platform)) }
      }
    ];
  });
  const orphans = listDirs(root)
    .filter((name) => join(root, name) !== rosterFolder(machine))
    .map((name) => join(root, name))
    .filter((folder) => !kept.some((path) => samePath(resolvedPath(path), resolvedPath(folder), dirs.platform)))
    .map((folder): FootprintItem => {
      const was = boundHome(folder);
      return {
        id: `history:${folder}`,
        group: GROUPS.LEFTOVER,
        area: 'History',
        title: `History of ${was ? basename(was) : 'an agent'}, an agent that is gone`,
        why: 'History an agent kept outside its folder, left behind when the agent was removed or moved.',
        path: folder,
        removal: { kind: 'command', commands: [deleteCommand(folder, dirs.platform)] }
      };
    });
  return [
    ...own,
    ...orphans,
    // Left behind, so it comes after the histories inside it: it goes only once they have.
    ...when(existsSync(root), {
      id: 'history-root',
      group: GROUPS.LEFTOVER,
      area: 'History',
      title: 'The folder that holds agents’ version history',
      why: 'Where cloud-synced agents keep their history. It goes only once it is empty, so a history you kept stays.',
      path: root,
      removal: { kind: 'command', commands: [deleteEmptyCommand(root, dirs.platform)] }
    })
  ];
};

const shellFunction = (machine: Machine): FootprintItem[] => {
  const byFile = Map.groupBy(agentFunctions(machine.dirs.user), (found) => found.path);
  return [...byFile].map(([path, found]) => ({
    id: `shell-function:${path}`,
    group: GROUPS.PASTED,
    area: 'Shell',
    title: 'The agent launcher, agent()',
    why: 'Starts Claude Code with the agent’s own Claude sign-in when its folder has one, and plain claude anywhere else. The cmux Claude Code button can run it too.',
    path,
    removal: {
      kind: 'edit',
      lines: found.flatMap((each) => each.lines),
      note: 'Delete the function, from its first line to its closing brace, then open a new terminal. Until then, an agent with its own sign-in still starts through it.'
    }
  }));
};

const helpdesk = (machine: Machine): FootprintItem[] => {
  const { temp, platform } = machine.dirs;
  const folder = downloadsFolder(temp, machine.plugin);
  return when(existsSync(folder), {
    id: 'helpdesk-files',
    group: GROUPS.LEFTOVER,
    area: 'Helpdesk',
    title: countOf(listDirs(folder).length, 'attachment download'),
    why: 'Attachments the helpdesk tools fetched for the agent to read. A new download clears the ones older than a day.',
    path: folder,
    removal: { kind: 'command', commands: [deleteCommand(folder, platform)] }
  });
};

/** Folders holding the plugin itself, outside the host CLIs' own copies: a clone, or a copy loaded in place. */
const pluginFolders = (machine: Machine): string[] => {
  const { dirs, plugin } = machine;
  const codex = readToml(join(dirs.codex, 'config.toml')).marketplaces;
  const codexSources = Object.values(isRecord(codex) ? codex : {}).flatMap((entry) =>
    isRecord(entry) && entry.source_type === 'local' && typeof entry.source === 'string' ? [entry.source] : []
  );
  const hostCopies = [dirs.claude, dirs.codex, dirs.gemini];
  // The copy this list runs from is the plugin by construction. Elsewhere a marketplace folder can hold other plugins
  // and files: only a copy of the plugin itself is offered for deletion.
  const elsewhere = [
    ...claudeMarketplaces(machine).map(({ folder }) => folder),
    ...codexSources,
    ...entriesOf(readJson(join(dirs.gemini, 'config', 'plugins.json')))
  ].filter((folder) => existsSync(folder) && isPluginCopy(folder, plugin));
  const candidates = [...(existsSync(dirs.plugin) ? [dirs.plugin] : []), ...elsewhere]
    .map(resolvedPath)
    .filter((folder) => !hostCopies.some((host) => isInside(folder, resolvedPath(host), dirs.platform)));
  return candidates.filter(
    (folder, index) => candidates.findIndex((other) => samePath(other, folder, dirs.platform)) === index
  );
};

const pluginItems = (machine: Machine): FootprintItem[] =>
  pluginFolders(machine).flatMap((folder): FootprintItem[] => {
    const { platform } = machine.dirs;
    const packages = join(folder, 'node_modules');
    const clone = existsSync(join(folder, '.git'));
    return [
      ...when(existsSync(packages), {
        id: `packages:${folder}`,
        group: GROUPS.SHARED,
        area: 'Plugin',
        title: 'Its packages, with Chromium',
        why: 'bun install puts the plugin’s packages here, with the Chromium the browser tools drive inside them.',
        path: packages,
        removal: { kind: 'command', commands: [deleteCommand(packages, platform)] }
      }),
      {
        id: `${clone ? 'clone' : 'plugin-folder'}:${folder}`,
        group: GROUPS.SHARED,
        area: 'Plugin',
        title: clone ? 'Your clone of the plugin’s code' : 'A copy of the plugin',
        why: clone
          ? 'A git clone the agents load the plugin from. It is code: anything you changed or never pushed goes with it.'
          : 'A copy of the plugin the agents load in place.',
        path: folder,
        removal: {
          kind: 'command',
          commands: [deleteCommand(folder, platform)],
          note: clone
            ? 'Delete it only when nothing in it is yours: check git status and git log first. Anything else it holds, other plugins included, goes with it.'
            : 'Anything else it holds, other plugins included, goes with it.'
        }
      }
    ];
  });

const xcode = (machine: Machine): FootprintItem[] =>
  machine.dirs.platform !== 'darwin'
    ? []
    : machine.homes
        .filter((home) => existsSync(join(home, '.claude', 'rules', 'xcode.md')))
        .map((home) => ({
          id: `xcode:${home}`,
          group: GROUPS.AGENT,
          home,
          area: 'Xcode',
          title: 'Headless Xcode may serve its code',
          why: 'The Xcode pack had you let headless Xcode serve the folder this agent’s code is in, with sudo xcrun mcp-server allow-folder.',
          path: join(home, '.claude', 'rules', 'xcode.md'),
          removal: {
            kind: 'manual',
            commands: ['xcrun mcp-server status'],
            note: 'The line lists the folders headless Xcode serves, each with an id. The grant is the folder’s, not the agent’s: deny it, with sudo xcrun mcp-server deny followed by that id, only when no other agent works in that folder. Xcode keeps that list, so this can’t be checked from here.'
          }
        }));

const folders = (machine: Machine): FootprintItem[] =>
  machine.homes.map((home) => ({
    id: `folder:${home}`,
    group: GROUPS.AGENT,
    home,
    area: 'Folder',
    title: 'Its own folder, your files',
    why: 'Everything the agent knows: its memory, projects, tasks and reports. These are your files.',
    path: home,
    removal: { kind: 'folder', commands: [deleteCommand(home, machine.dirs.platform)] }
  }));

// The web sidebar's roster shares the plugin's state folder with the histories, so the history scan passes over it.
const rosterFolder = ({ dirs, plugin }: Machine): string => dirname(rosterIn(dirs.state, plugin));

const webSidebar = (machine: Machine): FootprintItem[] => {
  const { dirs } = machine;
  const folder = rosterFolder(machine);
  return when(existsSync(folder), {
    id: 'web-sidebar-roster',
    group: GROUPS.SHARED,
    area: 'Sidebar',
    title: 'The list of agents the sidebar can switch between',
    why: 'Each agent adds itself when its sidebar page is written, so every agent’s sidebar can go to the others. Each page and its data live in the agent’s own folder.',
    path: folder,
    removal: { kind: 'command', commands: [deleteCommand(folder, dirs.platform)] }
  });
};

/**
 * Everything outside the host CLIs, each agent's folder last so it is the last of that agent's items. The roster comes
 * before the histories, whose state folder it sits in and which goes only once it is empty.
 */
export const machineItems = (machine: Machine): FootprintItem[] => [
  ...webSidebar(machine),
  ...history(machine),
  ...xcode(machine),
  ...pluginItems(machine),
  ...WORKSTATIONS.flatMap((station) => station.footprint?.(machine) ?? []),
  ...shellFunction(machine),
  ...helpdesk(machine),
  ...folders(machine)
];
