import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import {
  activeWindow,
  browsersIn,
  dockTabs,
  homeWorkspace,
  pageSurface,
  sidebarControls
} from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl, parseTake, samePage } from '../../../../mods/workstations/page';
import type { CmuxCall } from './app';
import { openArgs, workspaceForWith } from './sidebar';

const ADA = '/Users/ada/Agents/Ada';
const PAGE = pageUrl(ADA);
const surface = (type: string, url: string | null, ref: string, dock = false) => ({ type, url, ref, ...(dock ? { dock_scope: 'global' } : {}) });
const TREE = {
  active: { workspace_id: '11111111-1111-1111-1111-111111111111', workspace_ref: 'workspace:2', window_ref: 'window:1' },
  windows: [
    {
      ref: 'window:1',
      workspaces: [
        { panes: [{ surfaces: [surface('terminal', null, 'surface:1'), surface('browser', `${PAGE}x`, 'surface:2')] }] },
        { panes: [{ surfaces: [surface('browser', `${PAGE}?host=cmux#jobs`, 'surface:3', true)] }] }
      ]
    }
  ]
};

test('the bridge looks for the page at the address the CLI writes, whatever the home’s path holds', () => {
  ['/Users/ada/Agents/Ada', '/Users/ada/My Agents/Ada', '/Users/ada/Agents/A#1', '/Users/ada/Agents/Why?', '/Users/ada/100%/Ada', '/Users/ada/Agents/Ådä'].forEach(
    (home) => expect(pageUrl(home), home).toBe(pathToFileURL(`${home}/dashboard.sidebar.html`).href)
  );
  expect(pageUrl(`${ADA}/`)).toBe(PAGE);
});

test('finds the home’s page in any pane by its address, whatever follows it', () => {
  expect(pageSurface(TREE, PAGE)).toBe('surface:3');
  expect(pageSurface(TREE, pageUrl('/Users/ada/Agents/Nova'))).toBeNull();
  expect(pageSurface(null, PAGE)).toBeNull();
  expect(browsersIn(TREE).map(({ ref }) => ref)).toEqual(['surface:2', 'surface:3']);
  const docked = (window: string, ref: string) => ({ ref: window, workspaces: [{ panes: [{ surfaces: [{ ...surface('browser', '', ref, true), title: 'Ada' }] }] }] });
  expect(dockTabs({ active: { window_ref: 'window:2' }, windows: [docked('window:1', 'surface:5'), docked('window:2', 'surface:6')] }), "this window's Dock only, a tab still loading included").toEqual([
    { ref: 'surface:6', title: 'Ada', url: '' }
  ]);
  expect(dockTabs(TREE).map((tab) => tab.ref), 'the Dock tab, not the pane tabs').toEqual(['surface:3']);
  expect(activeWindow(TREE)).toBe('window:1');
  expect(activeWindow({})).toBeNull();
});

const NOVA = '/Users/ada/Agents/Nova';
const listed = (...workspaces: Record<string, unknown>[]) => ({ workspaces });

test("a click opens in the home's workspace: the selected one when it is the home's, else another of the home's, never another agent's", () => {
  const novaSelected = { id: 'W-1', selected: true, current_directory: NOVA };
  const ada = { id: 'W-2', selected: false, current_directory: ADA };
  expect(homeWorkspace(listed(novaSelected, ada), ADA), "in Nova's workspace, Ada's opens in Ada's").toBe('W-2');
  expect(homeWorkspace(listed(novaSelected, ada), NOVA)).toBe('W-1');
  const adaToo = { id: 'W-3', selected: true, current_directory: `${ADA}/` };
  expect(homeWorkspace(listed(ada, adaToo), ADA), 'the one in view, when it is the home’s').toBe('W-3');
  const elsewhere = [`${ADA}/projects/site`, `${ADA}-old`, '/Users/ada/Agents'].map((folder, index) => ({ id: `W-${index + 4}`, current_directory: folder }));
  expect(homeWorkspace(listed(...elsewhere, { id: 'W-9' }), ADA), 'a folder inside the home, beside it, above it, or none is not the home').toBeNull();
  expect(homeWorkspace(null, ADA)).toBeNull();
});

test("with none of the home's workspaces in the window in view, one is made for it there, named for the agent", () => {
  const run = (workspaces: Record<string, unknown>[] | null) => {
    const calls: string[][] = [];
    const call = (args: string[]): CmuxCall => {
      calls.push(args);
      if (args.includes('list') && workspaces === null) {
        return { ok: false, output: 'timed out' };
      }
      const answer = args.includes('tree') ? TREE : args.includes('list') ? listed(...(workspaces ?? [])) : { workspace_id: 'W-new' };
      return { ok: true, output: JSON.stringify(answer) };
    };
    return { id: workspaceForWith(call)(ADA, 'Ada'), calls };
  };
  const unread = run(null);
  expect(unread.id, 'a list that fails makes no workspace').toBeNull();
  expect(unread.calls.some((args) => args.includes('create'))).toBe(false);
  const found = run([{ id: 'W-2', current_directory: ADA }]);
  expect(found.id).toBe('W-2');
  expect(found.calls.at(-1)).toEqual(['--json', 'workspace', 'list', '--window', 'window:1']);
  const made = run([{ id: 'W-1', selected: true, current_directory: NOVA }]);
  expect(made.id).toBe('W-new');
  expect(made.calls.at(-1)).toEqual(['--json', 'workspace', 'create', '--cwd', ADA, '--name', 'Ada', '--window', 'window:1']);
});

test("the Dock config's sidebar controls are each agent's page, never another browser or a terminal", () => {
  const config = {
    controls: [
      { id: 'agentlayer-ada', title: 'Ada', type: 'browser', url: `${PAGE}#host=cmux` },
      { id: 'agentlayer-sidebar', type: 'browser', url: pageUrl('/Users/ada/Agents/Nova') },
      { id: 'docs', type: 'browser', url: 'https://example.com/dashboard.html' },
      { id: 'mine', title: 'My view', type: 'browser', url: PAGE },
      { type: 'browser', url: PAGE },
      { id: 'git', command: 'lazygit' }
    ]
  };
  expect(sidebarControls(config)).toEqual([
    { id: 'agentlayer-ada', title: 'Ada', url: `${PAGE}#host=cmux` },
    { id: 'agentlayer-sidebar', title: 'agentlayer-sidebar', url: pageUrl('/Users/ada/Agents/Nova') }
  ]);
  expect(sidebarControls(null)).toEqual([]);
});

test('two folders whose names differ only by an escape are two pages', () => {
  expect(samePage(pageUrl('/X/A#'), pageUrl('/X/A%23'))).toBe(false);
  expect(samePage(pageUrl('/X/A?'), pageUrl('/X/A%3F'))).toBe(false);
  expect(samePage('file:///Users/ada/~/dashboard.sidebar.html', 'file:///Users/ada/%7E/dashboard.sidebar.html')).toBe(true);
  expect(samePage('file:///A%E0/dashboard.sidebar.html', 'file:///A%E0/dashboard.sidebar.html'), 'a malformed escape still compares').toBe(true);
});

test("reads a take: the page load's id and its click, or nothing when the page wasn't the one asked for", () => {
  expect(parseTake('{"doc":"d1","click":{"n":1,"line":"messages decide later p-1"}}')).toEqual({ doc: 'd1', click: { n: 1, line: 'messages decide later p-1' } });
  expect(parseTake('{"doc":"d1","click":null}')).toEqual({ doc: 'd1', click: null });
  expect(parseTake('{"doc":"d1","click":{"n":"1","line":"x"}}')).toEqual({ doc: 'd1', click: null });
  expect(parseTake('{"doc":null}')).toBeNull();
  expect(parseTake('OK')).toBeNull();
});

test('one page whichever encoder spelled its address, and never another', () => {
  expect(samePage('file:///Users/ada/A~B/dashboard.sidebar.html#jobs', 'file:///Users/ada/A%7EB/dashboard.sidebar.html')).toBe(true);
  expect(samePage('file:///Users/ada/My%20Agents/dashboard.sidebar.html?host=cmux', pageUrl('/Users/ada/My Agents'))).toBe(true);
  expect(samePage(pageUrl('/Users/ada/Agents/Nova'), PAGE)).toBe(false);
  expect(samePage('file:///bad%E0%A4%A/dashboard.sidebar.html', 'file:///bad%E0%A4%A/dashboard.sidebar.html'), 'a malformed escape still compares').toBe(true);
});

test("opens a home's page as a browser tab of the operator's workspace, and any other file with cmux's own viewer", () => {
  expect(openArgs('/Users/ada/Agents/Ada/roadmap.html', 'ws-1')).toEqual([
    'new-surface', '--type', 'browser', '--url', pathToFileURL('/Users/ada/Agents/Ada/roadmap.html').href, '--workspace', 'ws-1', '--focus', 'true'
  ]);
  expect(openArgs('/Users/ada/Agents/Ada/tasks/x-001.md', 'ws-1')).toEqual(['open', '/Users/ada/Agents/Ada/tasks/x-001.md', '--workspace', 'ws-1', '--focus', 'true']);
  expect(openArgs('/Users/ada/My Agents/Ada/r.HTM', null)).toEqual(['new-surface', '--type', 'browser', '--url', 'file:///Users/ada/My%20Agents/Ada/r.HTM', '--focus', 'true']);
});
