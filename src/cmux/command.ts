import { pathToFileURL } from 'node:url';
import { FILES, FOLDERS } from '@/config';
import { CLI_COMMAND } from '@/shared/naming';
import { readHomeState } from '@/sidebar/entry';
import { writeSidebarPage } from '@/sidebar/page';
import { buildWork } from '@/work/build';
import { cmuxTooOld, cmuxVersion, MIN_CMUX } from './app';
import { seedDock, showInDock } from './dock';
import { homeEntry } from './entry';
import { defaultTarget, refreshSidebar, removeSidebar } from './lifecycle';

const USAGE = `Usage: ${CLI_COMMAND} cmux sidebar <install|refresh|remove> | cmux console | cmux act <line>`;
const INSTALL = `${CLI_COMMAND} cmux sidebar install`;
const NOT_INSTALLED = `The AgentLayer sidebar isn’t installed. Add this home from a terminal inside cmux with: ${INSTALL}`;

const REFRESHED = {
  'not-installed': NOT_INSTALLED,
  'not-joined': `This home isn’t in the AgentLayer sidebar. Add it from a terminal inside cmux with: ${INSTALL}`,
  unchanged: 'The sidebar is up to date.',
  written: 'The sidebar now shows this home’s latest projects and tasks.'
} as const;

const REMOVED = {
  'not-installed': 'The AgentLayer sidebar isn’t installed.',
  'not-joined': 'This home isn’t in the AgentLayer sidebar.',
  removed: 'This home is out of the AgentLayer sidebar; the other homes stay.',
  'removed-file': `This was the sidebar's last home, so it's deleted. Pick another right sidebar with: cmux right-sidebar set files`
} as const;

const SEEDED = {
  added: 'New cmux windows open it in their Dock too (~/.config/cmux/dock.json, backed up first).',
  present: '',
  unreadable: '~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was and new windows won’t open the sidebar.'
} as const;

// `cmux sidebar install`: this home's sidebar page, written and in the roster, shown in this window's Dock and seeded
// into new windows' Docks. Every agent on the Mac shares the one page in the Dock, through its picker.
const installInDock = async (): Promise<number> => {
  const version = cmuxVersion();
  if (!version || cmuxTooOld(version)) {
    console.error(
      version
        ? `cmux ${version} is too old for the sidebar: update it to ${MIN_CMUX} or later.`
        : 'cmux isn’t installed in /Applications. Get it from https://cmux.com, then run this again.'
    );
    return 1;
  }
  const work = buildWork();
  if (writeSidebarPage(FOLDERS.HOME, work) === 'failed') {
    console.error('The sidebar page couldn’t be written; the reason is in the plugin log.');
    return 1;
  }
  const { refreshHome } = await import('@/adapters');
  refreshHome(FOLDERS.HOME, work);
  const page = pathToFileURL(FILES.SIDEBAR_PAGE).href;
  const shown = showInDock(page);
  if (shown === 'failed') {
    console.error('cmux didn’t add the sidebar to the Dock. Run this from a terminal inside cmux.');
    return 1;
  }
  const name = work.agent.name;
  const said = shown === 'shown' ? `${name}’s sidebar is in the Dock.` : `A sidebar is in the Dock already; its agent picker reaches ${name}.`;
  console.log([said, SEEDED[seedDock(page)]].filter(Boolean).join(' '));
  return 0;
};

/**
 * `cmux sidebar …`: the cmux pack's verbs. Returns the process exit code.
 */
export const runCmuxCommand = async (command: string | undefined, args: string[]): Promise<number> => {
  const [verb] = args.filter((arg) => !arg.startsWith('--'));
  if (command === 'console') {
    const { runConsole } = await import('./console');
    return runConsole(args);
  }
  if (command === 'act') {
    const { act } = await import('./act');
    // Always 0: the result says how it went, so the runner that asked reads it rather than an error.
    console.log(JSON.stringify(await act(args.join(' '))));
    return 0;
  }
  const target = defaultTarget();
  if (command !== 'sidebar') {
    console.error(USAGE);
    return 1;
  }
  if (verb === 'install') {
    return installInDock();
  }
  if (verb === 'refresh') {
    const entry = homeEntry(FOLDERS.HOME, buildWork(), readHomeState());
    console.log(REFRESHED[refreshSidebar(FOLDERS.HOME, entry, target)]);
    return 0;
  }
  if (verb === 'remove') {
    console.log(REMOVED[removeSidebar(FOLDERS.HOME, target)]);
    return 0;
  }
  console.error(USAGE);
  return 1;
};
