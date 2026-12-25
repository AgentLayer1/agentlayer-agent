import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteCommand,
  GROUPS,
  homeNamed,
  MATCHED_NOTE,
  ownedBy,
  readJson,
  readLines,
  when,
  type FootprintItem,
  type Machine
} from '@/footprint/items';
import { isRecord, stringsOf, valueAt } from '@/shared/json-block';
import { dockConfigPath, sidebarControls } from '../../../../mods/workstations/adapters/cmux/read';
import { pageAddress } from '../../../../mods/workstations/page';
import { GHOSTTY_MARKER, HOST_ACTIONS, OWN_CODEX_ACTION } from './settings';

const filesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

// A page sits at its home's top, so its home is that exact folder, never a home that only contains it.
const pageHome = (machine: Machine, url: string): string | undefined => {
  try {
    return homeNamed(machine, dirname(fileURLToPath(pageAddress(url))));
  } catch {
    return undefined;
  }
};

const nativeSidebar = (machine: Machine): FootprintItem[] => {
  const path = join(machine.dirs.user, '.config', 'cmux', 'sidebars', 'agentlayer.js');
  return when(existsSync(path), {
    id: 'cmux-sidebar-file',
    group: GROUPS.SHARED,
    area: 'cmux',
    title: 'The older AgentLayer sidebar',
    why: 'The native cmux sidebar file from before the sidebar moved to the Dock; no agent uses it.',
    path,
    removal: { kind: 'command', commands: [deleteCommand(path, machine.dirs.platform)] }
  });
};

// The control `workstations sidebar install` adds for each agent so every new cmux window opens its page in the Dock,
// and the copies it made of the file first.
const dock = (machine: Machine): FootprintItem[] => {
  const path = dockConfigPath(machine.dirs.user);
  const folder = dirname(path);
  const backups = filesIn(folder)
    .filter((name) => name.startsWith('dock.json.bak-'))
    .map((name) => join(folder, name));
  return [
    ...sidebarControls(readJson(path)).map(
      (control): FootprintItem => ({
        id: `cmux-dock-control:${control.id}`,
        // The agent whose page it opens owns it; one whose agent is gone was left behind.
        ...ownedBy(pageHome(machine, control.url)),
        area: 'cmux',
        title: `${control.title}’s tab in cmux’s Dock`,
        why: 'Installing the sidebar added a control that opens this agent’s page as a Dock tab.',
        path,
        removal: {
          kind: 'edit',
          lines: [`controls: the entry whose id is "${control.id}"`],
          note: 'Delete that entry from the list, then close its tab in any Dock that has it open.'
        }
      })
    ),
    ...when(backups.length > 0, {
      id: 'cmux-dock-backups',
      group: GROUPS.SHARED,
      area: 'cmux',
      title: 'Backups of your Dock settings',
      why: 'The copies installing the sidebar made before it changed dock.json.',
      path: folder,
      removal: { kind: 'command', commands: backups.map((backup) => deleteCommand(backup, machine.dirs.platform)) }
    })
  ];
};

const cmuxSettings = (machine: Machine): FootprintItem[] => {
  const { dirs } = machine;
  const folder = join(dirs.user, '.config', 'cmux');
  const path = join(folder, 'cmux.json');
  const template = readJson(join(dirs.plugin, 'install', 'templates', 'cmux.json'));
  const yours = readJson(path);
  const templateActions = isRecord(template.actions) ? template.actions : {};
  // Where an agent has its own account, its host's button starts through `agent`.
  const ownAccount: Readonly<Record<string, string>> = { claude: 'agent', codex: OWN_CODEX_ACTION.command };
  const variants = (name: string, action: unknown): unknown[] =>
    name in ownAccount && isRecord(action) ? [action, { ...action, command: ownAccount[name] }] : [action];
  const actions = Object.entries({ ...templateActions, ...HOST_ACTIONS })
    .filter(([name, action]) =>
      variants(name, action).some((variant) => Bun.deepEquals(valueAt(yours, 'actions', name), variant))
    )
    .map(([name]) => name);
  const buttons = stringsOf(valueAt(yours, 'ui', 'surfaceTabBar', 'buttons')).filter((name) => actions.includes(name));
  const ourBindings = valueAt(template, 'shortcuts', 'bindings');
  const bindings = Object.entries(isRecord(ourBindings) ? ourBindings : {})
    .filter(([name, value]) => valueAt(yours, 'shortcuts', 'bindings', name) === value)
    .map(([name, value]) => `shortcuts.bindings.${name}: ${JSON.stringify(value)}`);
  const computerUse = valueAt(yours, 'computerUse', 'enabled');
  const lines = [
    ...actions.map((name) => `actions.${name}`),
    ...buttons.map((name) => `ui.surfaceTabBar.buttons: "${name}"`),
    ...bindings,
    ...(computerUse !== undefined && computerUse === valueAt(template, 'computerUse', 'enabled')
      ? [`computerUse.enabled: ${JSON.stringify(computerUse)}`]
      : [])
  ];
  const backups = filesIn(folder)
    .filter((name) => name.startsWith('cmux.json.bak-'))
    .map((name) => join(folder, name));
  return [
    ...when(lines.length > 0, {
      id: 'cmux-settings',
      group: GROUPS.PASTED,
      area: 'cmux',
      title: 'Recommended buttons and shortcuts',
      why: 'The setup recommended a button per agent CLI, a Sessions button that opens the cmux Manager, and a few shortcuts.',
      path,
      removal: {
        kind: 'edit',
        lines,
        note: `Delete each of these from the file: a key with its value, or a name from the list named before it. ${MATCHED_NOTE} Then reload from a cmux tab with: cmux reload-config`
      }
    }),
    ...when(backups.length > 0, {
      id: 'cmux-backups',
      group: GROUPS.PASTED,
      area: 'cmux',
      title: 'Backups of your cmux settings',
      why: 'The copies the setup had you make before you pasted into cmux.json.',
      path: folder,
      removal: { kind: 'command', commands: backups.map((backup) => deleteCommand(backup, dirs.platform)) }
    })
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
    // The pasted block is the marker and template lines; anything the user added after it is theirs.
    const marked = lines.flatMap((line, index) => {
      if (line !== GHOSTTY_MARKER) {
        return [];
      }
      const end = lines.findIndex((next, position) => position > index && next.trim() === '');
      return lines
        .slice(index, end === -1 ? lines.length : end)
        .filter((kept) => kept === GHOSTTY_MARKER || settings.includes(kept));
    });
    const fromTemplate =
      title !== undefined && lines.includes(title) ? lines.filter((line) => settings.includes(line)) : [];
    const found = [...new Set([...marked, ...fromTemplate])];
    return when(found.length > 0, {
      id: `ghostty:${path}`,
      group: GROUPS.PASTED,
      area: 'Ghostty',
      title: 'Recommended terminal settings',
      why: 'The setup recommended a font, a light and dark theme, splits and tabs, and a long scrollback.',
      path,
      removal: {
        kind: 'edit',
        lines: found,
        note: `Delete these lines, then reload Ghostty with Cmd+Shift+comma. A file that holds nothing else can go whole. ${MATCHED_NOTE}`
      }
    });
  });
};

/** What cmux setup leaves on the machine: the older sidebar file, the Dock control, the pasted cmux and Ghostty settings, their backups. */
export const cmuxFootprint = (machine: Machine): FootprintItem[] => [
  ...nativeSidebar(machine),
  ...dock(machine),
  ...cmuxSettings(machine),
  ...ghostty(machine)
];
