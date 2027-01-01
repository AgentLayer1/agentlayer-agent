/**
 * What AgentLayer leaves on the machine outside the host CLIs: the history folders, what an older version put in
 * cmux's settings, a shell function, helpdesk downloads, Xcode's folder grant, the Mac app, the plugin's own folders,
 * and each agent's folder itself.
 */
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadsFolder } from '@/helpdesk/download';
import { boundHome, linkTarget, ownsHome, recordedGitDir } from '@/home/git-dir-record';
import { entriesOf } from '@/hosts/adapters/antigravity/host';
import { agentFunctions } from '@/hosts/adapters/claude/launcher';
import { isRecord } from '@/shared/json-block';
import { macApps } from '@/shared/mac-app';
import { dataDirOf } from '@/shared/naming';
import { isInside, isOwnFile, resolvedPath, samePath } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { countOf } from '@/shared/utils';
import { pluginCopyOf } from '@/upgrade/plugin-copy';
import { claudeMarketplaces } from './claude';
import {
  deleteCommand,
  deleteEmptyCommand,
  GROUPS,
  homeNamed,
  isPluginCopy,
  ownedBy,
  readJson,
  readToml,
  when,
  type FootprintItem,
  type Machine
} from './items';

/** Everything of the fixed copy Codex marketplace installs run from: the folder, its record, and what a cut-off update left. */
const fixedCopyNames = (root: string): string[] =>
  existsSync(root) ? readdirSync(root).filter((name) => /^plugin(\.|$)/.test(name)) : [];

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
    .filter((name) => name.endsWith('.git'))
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
    ...when(existsSync(root) && readdirSync(root).length !== (fixedCopyNames(root).length || -1), {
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
    why: 'Starts Claude Code, or Codex with --codex, on the agent’s own account when its folder has one, and on yours anywhere else. With --agy it starts Antigravity, on yours.',
    path,
    removal: {
      kind: 'edit',
      lines: found.flatMap((each) => each.lines),
      note: 'Delete the function, from its first line to its closing brace, then open a new terminal. Until then, an agent with its own sign-in still starts through it. A button or shortcut of yours that runs agent stops working with it.'
    }
  }));
};

// The home a sidebar page's address names; undefined for any other page.
const sidebarHome = (url: unknown): string | undefined => {
  try {
    const page = fileURLToPath(String(url).replace(/[?#].*$/, ''));
    return basename(page) === 'dashboard.sidebar.html' ? dirname(page) : undefined;
  } catch {
    return undefined;
  }
};

// The name an earlier version gave its copies; any other is the operator's own.
const DOCK_COPY = /^dock\.json\.bak-\d{8}-\d{6}(-\d+)?$/;

// Before the Mac app, each agent's sidebar was a tab in cmux's Dock, and before that a file of cmux's own.
const cmux = (machine: Machine): FootprintItem[] => {
  const folder = join(machine.dirs.user, '.config', 'cmux');
  const path = join(folder, 'dock.json');
  const { controls } = readJson(path);
  const tabs = (Array.isArray(controls) ? controls : []).filter(isRecord).flatMap((control) => {
    const home = sidebarHome(control.url);
    // One without our id is a tab the operator made for the same page.
    return home !== undefined && String(control.id).startsWith('agentlayer-') ? [{ id: String(control.id), home }] : [];
  });
  const copies = (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [])
    .filter((entry) => entry.isFile() && DOCK_COPY.test(entry.name))
    .map((entry) => entry.name);
  const files = [...[join('sidebars', 'agentlayer.js')].filter((name) => existsSync(join(folder, name))), ...copies].map((name) =>
    join(folder, name)
  );
  return [
    ...tabs.map(
      ({ id, home }): FootprintItem => ({
        id: `cmux-dock:${home}`,
        ...ownedBy(homeNamed(machine, home)),
        area: 'cmux',
        title: `${basename(home)}’s tab in cmux’s Dock`,
        why: 'An earlier version put the agent’s sidebar there. Nothing runs its buttons any more; the Mac app shows the sidebar now.',
        path,
        removal: { kind: 'edit', lines: [`controls: the entry whose id is "${id}"`], note: 'Delete that entry from the list, then close the tab.' }
      })
    ),
    ...when(files.length > 0, {
      id: 'cmux-files',
      group: GROUPS.SHARED,
      area: 'cmux',
      title: 'Files from the older cmux sidebar',
      why: 'The sidebar file an earlier version kept in cmux’s folder, and the copies it made of your Dock settings before it changed them.',
      path: folder,
      removal: { kind: 'command', commands: files.map((file) => deleteCommand(file, machine.dirs.platform)) }
    })
  ];
};

const macApp = ({ dirs, homes }: Machine): FootprintItem[] => {
  const library = join(dirs.user, 'Library');
  const preferences = join(library, 'Preferences', 'one.agentlayer.oppi.plist');
  // Listed whether or not the app is still here: only the app takes one away, and the agent reads it until its last day.
  const calendars = homes
    .map((home) => ({ home, path: join(dataDirOf(home), 'cache', 'calendar.json') }))
    .filter(({ home, path }) => isOwnFile(path, home))
    .map(
      ({ home, path }): FootprintItem => ({
        id: `calendar:${home}`,
        group: GROUPS.AGENT,
        home,
        area: 'Oppi for Mac',
        title: 'The calendar you shared with it',
        why: 'The events of the calendars you ticked for this agent, which the app keeps in its folder.',
        path,
        removal: { kind: 'command', commands: [deleteCommand(path, dirs.platform)] }
      })
    );
  const kept = [join(library, 'Application Support', 'Oppi'), join(library, 'Caches', 'one.agentlayer.oppi'), preferences].filter((path) =>
    existsSync(path)
  );
  const [first] = kept;
  if (first === undefined) {
    return calendars;
  }
  const apps = macApps(dirs.user).filter((path) => existsSync(path));
  return [
    ...(apps.length > 0 ? homes : []).map(
      (home): FootprintItem => ({
        id: `mac-app:${home}`,
        group: GROUPS.AGENT,
        home,
        area: 'Oppi for Mac',
        title: 'Its place in the menu bar app',
        why: 'The app runs this agent’s heartbeat and keeps the calendars you share with it in its folder.',
        path: first,
        removal: {
          kind: 'manual',
          commands: ['open -a Oppi'],
          note: 'If the app’s Settings, under Agents, list this agent, remove it there. That ends its heartbeat and takes its calendar file away. The app keeps that list, so this can’t be checked from here.'
        }
      })
    ),
    ...calendars,
    {
      id: 'mac-app',
      group: GROUPS.SHARED,
      area: 'Oppi for Mac',
      title: 'The app, its settings and its files',
      why: 'The optional menu bar app that shows your agents and runs their heartbeats.',
      path: first,
      removal: {
        kind: 'command',
        commands: [...apps, ...kept].map((path) => deleteCommand(path, dirs.platform)),
        note: 'If the app is still here, first turn off Open at login in its Settings, under General, then quit it, which ends the heartbeats it runs.'
      }
    }
  ];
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
    .filter((folder) => !hostCopies.some((host) => isInside(folder, resolvedPath(host), dirs.platform)))
    .filter((folder) => !samePath(folder, resolvedPath(pluginCopyOf(dirs.user)), dirs.platform));
  return candidates.filter(
    (folder, index) => candidates.findIndex((other) => samePath(other, folder, dirs.platform)) === index
  );
};

/** Listed whichever copy this list runs from, since no host's own records name it. */
const fixedCopy = (machine: Machine): FootprintItem[] => {
  const { platform, user } = machine.dirs;
  const copy = pluginCopyOf(user);
  const root = dirname(copy);
  const names = fixedCopyNames(root);
  const isAlone = names.length > 0 && readdirSync(root).length === names.length;
  return when(names.length > 0, {
    id: 'codex-plugin-copy',
    group: GROUPS.SHARED,
    area: 'Codex',
    title: 'The copy of the plugin your agents run, with Chromium',
    why: 'Codex deletes a plugin’s folder when it updates it, so the agents run from this copy, with the plugin’s packages inside.',
    path: copy,
    removal: {
      kind: 'command',
      commands: [
        ...names.map((name) => deleteCommand(join(root, name), platform)),
        ...(isAlone ? [deleteEmptyCommand(root, platform)] : [])
      ]
    }
  });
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

/** Everything outside the host CLIs, each agent's folder last so it is the last of that agent's items. */
export const machineItems = (machine: Machine): FootprintItem[] => [
  ...history(machine),
  ...xcode(machine),
  ...macApp(machine),
  ...fixedCopy(machine),
  ...pluginItems(machine),
  ...cmux(machine),
  ...shellFunction(machine),
  ...helpdesk(machine),
  ...folders(machine)
];
