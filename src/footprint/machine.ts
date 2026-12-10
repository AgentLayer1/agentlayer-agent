/**
 * What AgentLayer leaves on the machine outside the host CLIs: the history folders, the cmux sidebar and terminal
 * settings, a shell function, helpdesk downloads, Xcode's folder grant, the plugin's own folders, and each agent's
 * folder itself.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { sidebarFile, parseSidebar, SIDEBAR_NAME } from '@/cmux/file';
import { GHOSTTY_MARKER, HOST_ACTIONS } from '@/cmux/settings';
import { HELPDESK_PREFIX } from '@/helpdesk/download';
import { boundHome, recordedGitDir } from '@/home/git-dir-record';
import { isRecord } from '@/shared/json-block';
import { isInside, resolvedPath, samePath } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { claudeMarketplaces, holdsPlugin } from './claude';
import {
  at,
  deleteCommand,
  deleteEmptyCommand,
  exists,
  GROUPS,
  homeNamed,
  quoted,
  readJson,
  readLines,
  readToml,
  strings,
  type FootprintItem,
  type Machine
} from './items';

const filesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/** Where a home's history lives when it isn't inside the home: the folder its `.git` file points at. */
const historyOf = (home: string): string | undefined => {
  const pointer = join(home, '.git');
  const written = isFile(pointer) ? /^gitdir:\s*(.+)$/m.exec(readFileSync(pointer, 'utf-8'))?.[1]?.trim() : undefined;
  const folder = recordedGitDir(home) ?? written;
  return folder === undefined ? undefined : resolve(home, folder);
};

const history = (machine: Machine): FootprintItem[] => {
  const { dirs, plugin } = machine;
  const root = join(dirs.state, plugin);
  const kept = machine.homes.flatMap((home) => historyOf(home) ?? []);
  const own = machine.homes.flatMap((home): FootprintItem[] => {
    const folder = historyOf(home);
    const pointer = join(home, '.git');
    const paths = [...(folder && exists(folder) ? [folder] : []), ...(isFile(pointer) ? [pointer] : [])];
    return paths.length === 0
      ? []
      : [
          {
            id: `history:${home}`,
            group: GROUPS.AGENT,
            home,
            area: 'History',
            title: 'Its history, kept outside the folder',
            why: 'A cloud-synced agent keeps its history outside its folder, where no sync service touches it, and a one-line .git file in the folder points there.',
            path: folder ?? pointer,
            removal: { kind: 'command', commands: paths.map((path) => deleteCommand(path, dirs.platform)) }
          }
        ];
  });
  const orphans = listDirs(root)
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
  const shared: FootprintItem[] = exists(root)
    ? [
        {
          id: 'history-root',
          group: GROUPS.SHARED,
          area: 'History',
          title: 'The folder that holds agents’ version history',
          why: 'Where cloud-synced agents keep their history. It goes only once it is empty, so a history you kept stays.',
          path: root,
          removal: { kind: 'command', commands: [deleteEmptyCommand(root, dirs.platform)] }
        }
      ]
    : [];
  return [...own, ...orphans, ...shared];
};

const sidebar = (machine: Machine): FootprintItem[] => {
  const { dirs } = machine;
  const path = sidebarFile(join(dirs.user, '.config', 'cmux', 'sidebars'));
  if (!exists(path)) {
    return [];
  }
  const parsed = parseSidebar(readFileSync(path, 'utf-8'));
  const joined = Object.keys(parsed?.homes ?? {}).flatMap((folder) => homeNamed(machine, folder) ?? []);
  const cli = join(dirs.plugin, 'src', 'cli.ts');
  return [
    ...joined.map(
      (home): FootprintItem => ({
        id: `cmux-sidebar:${home}`,
        group: GROUPS.AGENT,
        home,
        area: 'cmux',
        title: 'In the AgentLayer sidebar',
        why: 'The sidebar shows each agent’s projects and tasks; the last agent out deletes the sidebar file.',
        path,
        removal: {
          kind: 'command',
          commands: [`bun ${quoted(cli, dirs.platform)} cmux sidebar remove --home=${quoted(home, dirs.platform)}`]
        }
      })
    ),
    ...(joined.length === 0
      ? [
          {
            id: 'cmux-sidebar-file',
            group: GROUPS.SHARED,
            area: 'cmux',
            title: 'The AgentLayer sidebar',
            why: `The sidebar file, ${SIDEBAR_NAME}.js, with no agent left in it.`,
            path,
            removal: { kind: 'command', commands: [deleteCommand(path, dirs.platform)] }
          } satisfies FootprintItem
        ]
      : [])
  ];
};

const cmuxSettings = (machine: Machine): FootprintItem[] => {
  const { dirs } = machine;
  const folder = join(dirs.user, '.config', 'cmux');
  const path = join(folder, 'cmux.json');
  const template = readJson(join(dirs.plugin, 'install', 'templates', 'cmux.json'));
  const yours = readJson(path);
  const templateActions = isRecord(template.actions) ? template.actions : {};
  // The Claude Code button runs the agent launcher on a machine that has one.
  const variants = (name: string, action: unknown): unknown[] =>
    name === 'claude' && isRecord(action) ? [action, { ...action, command: 'agent' }] : [action];
  const actions = Object.entries({ ...templateActions, ...HOST_ACTIONS })
    .filter(([name, action]) =>
      variants(name, action).some((variant) => Bun.deepEquals(at(yours, 'actions', name), variant))
    )
    .map(([name]) => name);
  const buttons = strings(at(yours, 'ui', 'surfaceTabBar', 'buttons')).filter((name) => actions.includes(name));
  const ourBindings = at(template, 'shortcuts', 'bindings');
  const bindings = Object.entries(isRecord(ourBindings) ? ourBindings : {})
    .filter(([name, value]) => at(yours, 'shortcuts', 'bindings', name) === value)
    .map(([name, value]) => `shortcuts.bindings.${name}: ${JSON.stringify(value)}`);
  const computerUse = at(yours, 'computerUse', 'enabled');
  const lines = [
    ...actions.map((name) => `actions.${name}`),
    ...buttons.map((name) => `ui.surfaceTabBar.buttons: "${name}"`),
    ...bindings,
    ...(computerUse !== undefined && computerUse === at(template, 'computerUse', 'enabled')
      ? [`computerUse.enabled: ${JSON.stringify(computerUse)}`]
      : [])
  ];
  const backups = filesIn(folder)
    .filter((name) => name.startsWith('cmux.json.bak-'))
    .map((name) => join(folder, name));
  return [
    ...(lines.length > 0
      ? [
          {
            id: 'cmux-settings',
            group: GROUPS.PASTED,
            area: 'cmux',
            title: 'Recommended buttons and shortcuts',
            why: 'The setup recommended a button per agent CLI, a Manager button that opens the sidebar, and a few shortcuts.',
            path,
            removal: {
              kind: 'edit',
              file: path,
              lines,
              note: 'Delete each of these from the file: a key with its value, or a name from the list named before it. Then reload from a cmux tab with: cmux reload-config'
            }
          } satisfies FootprintItem
        ]
      : []),
    ...(backups.length > 0
      ? [
          {
            id: 'cmux-backups',
            group: GROUPS.PASTED,
            area: 'cmux',
            title: 'Backups of your cmux settings',
            why: 'The copies the setup had you make before you pasted into cmux.json.',
            path: folder,
            removal: { kind: 'command', commands: backups.map((backup) => deleteCommand(backup, dirs.platform)) }
          } satisfies FootprintItem
        ]
      : [])
  ];
};

const ghostty = (machine: Machine): FootprintItem[] => {
  const { dirs } = machine;
  const template = readLines(join(dirs.plugin, 'install', 'templates', 'ghostty.config'));
  const title = template.find((line) => line.startsWith('#') && /[a-z]/i.test(line));
  const settings = template.filter((line) => line.trim() !== '' && !line.startsWith('#'));
  return [
    join(dirs.user, '.config', 'ghostty', 'config'),
    join(dirs.user, 'Library', 'Application Support', 'com.mitchellh.ghostty', 'config')
  ].flatMap((path): FootprintItem[] => {
    const lines = readLines(path);
    const marked = lines.flatMap((line, index) => {
      if (line !== GHOSTTY_MARKER) {
        return [];
      }
      const end = lines.findIndex((next, position) => position > index && next.trim() === '');
      return lines.slice(index, end === -1 ? lines.length : end);
    });
    const fromTemplate =
      title !== undefined && lines.includes(title) ? lines.filter((line) => settings.includes(line)) : [];
    const found = [...new Set([...marked, ...fromTemplate])];
    return found.length === 0
      ? []
      : [
          {
            id: `ghostty:${path}`,
            group: GROUPS.PASTED,
            area: 'Ghostty',
            title: 'Recommended terminal settings',
            why: 'The setup recommended a font, a light and dark theme, splits and tabs, and a long scrollback.',
            path,
            removal: {
              kind: 'edit',
              file: path,
              lines: found,
              note: 'Delete these lines, then reload Ghostty with Cmd+Shift+comma. A file that holds nothing else can go whole.'
            }
          }
        ];
  });
};

const RC_FILES = ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile'];

const shellFunction = (machine: Machine): FootprintItem[] =>
  RC_FILES.map((name) => join(machine.dirs.user, name)).flatMap((path): FootprintItem[] => {
    const lines = readLines(path);
    const start = lines.findIndex((line) => line.trim() === 'agent() {');
    const end = lines.findIndex((line, index) => index > start && line.trim() === '}');
    const body = start === -1 || end === -1 ? [] : lines.slice(start, end + 1);
    if (!body.some((line) => line.includes('.env.claude.json'))) {
      return [];
    }
    return [
      {
        id: `shell-function:${path}`,
        group: GROUPS.PASTED,
        area: 'Shell',
        title: 'The agent launcher, agent()',
        why: 'Starts Claude Code with the agent’s own Claude sign-in when its folder has one, and plain claude anywhere else. The cmux Claude Code button can run it too.',
        path,
        removal: {
          kind: 'edit',
          file: path,
          lines: body,
          note: 'Delete the function, from its first line to its closing brace, then open a new terminal. Until then, an agent with its own sign-in still starts through it.'
        }
      }
    ];
  });

const helpdesk = (machine: Machine): FootprintItem[] => {
  const { temp, platform } = machine.dirs;
  const folders = listDirs(temp).filter((name) => name.startsWith(HELPDESK_PREFIX));
  const command =
    platform === 'win32'
      ? `Remove-Item -Recurse -Force -Path (Join-Path ${quoted(temp, platform)} '${HELPDESK_PREFIX}*')`
      : `rm -rf ${quoted(temp, platform)}/${HELPDESK_PREFIX}*`;
  return folders.length === 0
    ? []
    : [
        {
          id: 'helpdesk-files',
          group: GROUPS.LEFTOVER,
          area: 'Helpdesk',
          title: `${folders.length} attachment download${folders.length === 1 ? '' : 's'}`,
          why: 'Attachments the helpdesk tools fetched for the agent to read. A new download clears the ones older than a day.',
          path: temp,
          removal: { kind: 'command', commands: [command] }
        }
      ];
};

/** Folders holding the plugin itself, outside the host CLIs' own copies: a clone, or a copy loaded in place. */
const pluginFolders = (machine: Machine): string[] => {
  const { dirs, plugin } = machine;
  const codex = readToml(join(dirs.codex, 'config.toml')).marketplaces;
  const codexSources = Object.values(isRecord(codex) ? codex : {}).flatMap((entry) =>
    isRecord(entry) && entry.source_type === 'local' && typeof entry.source === 'string' ? [entry.source] : []
  );
  const antigravity = readJson(join(dirs.gemini, 'config', 'plugins.json')).entries;
  const antigravitySources = (Array.isArray(antigravity) ? antigravity : []).flatMap((entry) =>
    isRecord(entry) && typeof entry.path === 'string' ? [entry.path] : []
  );
  const hostCopies = [dirs.claude, dirs.codex, dirs.gemini];
  const candidates = [
    dirs.plugin,
    ...claudeMarketplaces(machine).map(({ folder }) => folder),
    ...codexSources,
    ...antigravitySources
  ]
    .filter((folder) => exists(folder) && holdsPlugin(folder, plugin))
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
    const clone = exists(join(folder, '.git'));
    return [
      ...(exists(packages)
        ? [
            {
              id: `packages:${folder}`,
              group: GROUPS.SHARED,
              area: 'Plugin',
              title: 'Its packages, with Chromium',
              why: 'bun install puts the plugin’s packages here, with the Chromium the browser tools drive inside them.',
              path: packages,
              removal: { kind: 'command', commands: [deleteCommand(packages, platform)] }
            } satisfies FootprintItem
          ]
        : []),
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
          ...(clone && { note: 'Delete it only when nothing in it is yours: check git status and git log first.' })
        }
      }
    ];
  });

const xcode = (machine: Machine): FootprintItem[] =>
  machine.dirs.platform !== 'darwin'
    ? []
    : machine.homes
        .filter((home) => exists(join(home, '.claude', 'rules', 'xcode.md')))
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
            note: 'The line lists the folders headless Xcode serves, each with an id. Deny this agent’s with sudo xcrun mcp-server deny followed by that id. Xcode keeps that list, so this can’t be checked from here.'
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

/** Per agent first and its folder last; the shared folders after the agents; then settings and leftovers. */
export const machineItems = (machine: Machine): { first: FootprintItem[]; last: FootprintItem[] } => ({
  first: [
    ...history(machine),
    ...sidebar(machine),
    ...xcode(machine),
    ...pluginItems(machine),
    ...cmuxSettings(machine),
    ...ghostty(machine),
    ...shellFunction(machine),
    ...helpdesk(machine)
  ],
  last: folders(machine)
});
