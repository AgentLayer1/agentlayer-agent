import { expect, test } from 'bun:test';
import { activeWorkspace, browsersIn, followMove, pageSurface, parseClicks } from '../../mods/heartbeat/page';
import { folderIn, lineIn } from './act';
import { startTalk } from './talk';

const PAGE = 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html';
const surface = (type: string, url: string | null, ref: string, dock = false) => ({ type, url, ref, ...(dock ? { dock_scope: 'global' } : {}) });
const TREE = {
  active: { workspace_id: '11111111-1111-1111-1111-111111111111', workspace_ref: 'workspace:2' },
  windows: [
    {
      workspaces: [
        { panes: [{ surfaces: [surface('terminal', null, 'surface:1'), surface('browser', `${PAGE}x`, 'surface:2')] }] },
        { panes: [{ surfaces: [surface('browser', `${PAGE}?host=cmux#jobs`, 'surface:3', true)] }] }
      ]
    }
  ]
};

test('finds the home’s page in any pane by its address, whatever follows it', () => {
  expect(pageSurface(TREE, PAGE)).toBe('surface:3');
  expect(pageSurface(TREE, 'file:///Users/ada/Agents/Nova/dashboard.sidebar.html')).toBeNull();
  expect(pageSurface(null, PAGE)).toBeNull();
  expect(browsersIn(TREE).map(({ ref, docked }) => `${ref}:${docked}`)).toEqual(['surface:2:false', 'surface:3:true']);
  expect(activeWorkspace(TREE)).toBe('11111111-1111-1111-1111-111111111111');
  expect(activeWorkspace({})).toBeNull();
});

test("the Dock's sidebar follows to this home only when its workspace is selected and another agent's page shows", () => {
  const nova = 'file:///Users/ada/Agents/Nova/dashboard.sidebar.html';
  const tree = (url: string, dock = true) => ({ windows: [{ workspaces: [{ panes: [{ surfaces: [surface('browser', url, 'surface:4', dock)] }] }] }] });
  const selected = (folder: string) => ({ workspaces: [{ selected: false, current_directory: '/x' }, { selected: true, current_directory: folder }] });
  const ada = '/Users/ada/Agents/Ada';
  expect(followMove(tree(`${nova}#agent=Nova&view=jobs`), selected(`${ada}/projects`), ada, PAGE)).toEqual({ ref: 'surface:4', url: `${PAGE}#view=jobs` });
  expect(followMove(tree(nova), selected(ada), `${ada}/`, PAGE)).toEqual({ ref: 'surface:4', url: `${PAGE}#host=cmux` });
  expect(followMove(tree(nova), selected('/Users/ada/Agents/Ada2'), ada, PAGE), 'a sibling folder is not this home').toBeNull();
  expect(followMove(tree(`${PAGE}#jobs`), selected(ada), ada, PAGE), 'already here').toBeNull();
  expect(followMove(tree(nova, false), selected(ada), ada, PAGE), 'a page in a pane, not the Dock, stays').toBeNull();
  expect(followMove(tree('https://example.com'), selected(ada), ada, PAGE), 'not a sidebar page').toBeNull();
});

test('takes only well-formed clicks from the outbox', () => {
  expect(parseClicks('[{"n":1,"line":"messages decide later p-1"},{"n":2,"open":"file:///x/"},{"n":"3","line":"x"},{"line":"y"},5]')).toEqual([
    { n: 1, line: 'messages decide later p-1' },
    { n: 2, open: 'file:///x/' }
  ]);
  expect(parseClicks('OK')).toEqual([]);
});

test('a line that opens a session opens in the operator’s workspace; other lines pass as they came', () => {
  expect(lineIn('messages decide start p-1', 'ws-1')).toBe('messages decide start p-1 --workspace=ws-1');
  expect(lineIn('session discuss task:lo-1', 'ws-1')).toBe('session discuss task:lo-1 --workspace=ws-1');
  expect(lineIn('session look ai-news', 'ws-1')).toBe('session look ai-news --workspace=ws-1');
  expect(lineIn('messages decide later p-1', 'ws-1')).toBe('messages decide later p-1');
  expect(lineIn('messages decide start p-1 --workspace=ws-9', 'ws-1')).toBe('messages decide start p-1 --workspace=ws-9');
  expect(lineIn('messages decide start p-1', null)).toBe('messages decide start p-1');
});

test('opens a session only on a slash command it builds, and hands one with no launcher back to run by hand', () => {
  expect(startTalk('look', 'no-such-job', undefined, [])).toEqual({ status: 'failed', line: 'Nothing to talk through for no-such-job.' });
  expect(startTalk('discuss', 'not-a-ref', undefined, []).status).toBe('failed');
  // No launchers, so the test never opens a tab in the cmux it may be running inside.
  const discuss = startTalk('discuss', 'task:lo-1', undefined, []);
  expect(discuss.status).toBe('requested');
  expect(discuss.line).toContain('talk-discuss-task-lo-1.prompt');
});

test('opens only the home’s folder and its projects’', () => {
  const data = { folder: 'file:///Users/ada/Agents/Ada', projects: [{ folder: 'file:///Users/ada/Agents/Ada/projects/x' }] };
  expect(folderIn('file:///Users/ada/Agents/Ada/projects/x', data)).toBe('/Users/ada/Agents/Ada/projects/x');
  expect(folderIn('file:///Users/ada/Agents/Ada', data)).toBe('/Users/ada/Agents/Ada');
  expect(folderIn('file:///Users/ada/Downloads', data)).toBeNull();
  expect(folderIn('file:///Users/ada/Agents/Ada', null)).toBeNull();
});
