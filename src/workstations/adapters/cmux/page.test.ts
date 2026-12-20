import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import { activeFolder, activeWorkspace, activeWindow, browsersIn, dockMove, pageSurface, selectedFolder } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl, parseTake, samePage } from '../../../../mods/workstations/page';

const ADA = '/Users/ada/Agents/Ada';
const PAGE = pageUrl(ADA);
const surface = (type: string, url: string | null, ref: string, dock = false) => ({ type, url, ref, ...(dock ? { dock_scope: 'global' } : {}) });
const TREE = {
  active: { workspace_id: '11111111-1111-1111-1111-111111111111', workspace_ref: 'workspace:2', window_ref: 'window:1' },
  windows: [
    {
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
  expect(browsersIn(TREE).map(({ ref, docked }) => `${ref}:${docked}`)).toEqual(['surface:2:false', 'surface:3:true']);
  expect(activeWorkspace(TREE)).toBe('11111111-1111-1111-1111-111111111111');
  expect(activeWindow(TREE)).toBe('window:1');
  expect(activeWorkspace({})).toBeNull();
});

test("the Dock's sidebar follows to this home only when the selected workspace is its and another agent's page shows", () => {
  const nova = pageUrl('/Users/ada/Agents/Nova');
  const tree = (url: string, dock = true) => ({ windows: [{ workspaces: [{ panes: [{ surfaces: [surface('browser', url, 'surface:4', dock)] }] }] }] });
  expect(dockMove(tree(`${nova}#agent=Nova&view=jobs`), `${ADA}/projects`, ADA)).toEqual({ ref: 'surface:4', url: `${PAGE}#view=jobs` });
  expect(dockMove(tree(nova), ADA, `${ADA}/`)).toEqual({ ref: 'surface:4', url: `${PAGE}#host=cmux` });
  expect(dockMove(tree(nova), '/Users/ada/Agents/Ada2', ADA), 'a sibling folder is not this home').toBeNull();
  expect(dockMove(tree(nova), undefined, ADA), 'no folder, no move').toBeNull();
  expect(dockMove(tree(`${PAGE}#jobs`), ADA, ADA), 'already here').toBeNull();
  expect(dockMove(tree(nova, false), ADA, ADA), 'a page in a pane, not the Dock, stays').toBeNull();
  expect(dockMove(tree('https://example.com'), ADA, ADA), 'not a sidebar page').toBeNull();
});

test('a selection names its folder in the event, which the bridge trusts over a second look at cmux', () => {
  const event = (payload: Record<string, unknown>, name = 'workspace.selected') =>
    JSON.stringify({ category: 'workspace', name, payload, type: 'event', workspace_id: 'W-2' });
  expect(selectedFolder(event({ cwd: `${ADA}/projects`, previous_workspace_id: 'W-1', selected: true, workspace_id: 'W-2' }))).toBe(`${ADA}/projects`);
  expect(selectedFolder(event({ cwd: ADA }, 'workspace.closed')), 'another event').toBeUndefined();
  expect(selectedFolder(event({ workspace_id: 'W-2' })), 'no folder in it').toBeUndefined();
  expect(selectedFolder('not json')).toBeUndefined();
});

test("at start, the folder is the workspace the operator is in, by the tree's active workspace", () => {
  const listed = { workspaces: [{ id: 'W-1', current_directory: '/Users/ada/Agents/Nova' }, { id: 'W-2', ref: 'workspace:2', current_directory: ADA }] };
  expect(activeFolder({ active: { workspace_id: 'W-2' } }, listed)).toBe(ADA);
  expect(activeFolder({ active: { workspace_ref: 'workspace:2' } }, listed)).toBe(ADA);
  expect(activeFolder({ active: {} }, listed), 'no active workspace, no folder').toBeUndefined();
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
