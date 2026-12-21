import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import { activeWorkspace, browsersIn, dockTabs, pageSurface, sidebarControls } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl, parseTake, samePage } from '../../../../mods/workstations/page';
import { openArgs } from './sidebar';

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
  expect(activeWorkspace(TREE)).toBe('11111111-1111-1111-1111-111111111111');
  expect(activeWorkspace({})).toBeNull();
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
