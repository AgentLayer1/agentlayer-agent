import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import { activeWorkspace, activeWindow, browsersIn, followMove, pageSurface, pageUrl, parseClicks } from '../../mods/heartbeat/page';
import { placed } from './act';
import { folderIn, parseLine } from './clicks';
import { startTalk } from './talk';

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

test("the Dock's sidebar follows to this home only when the operator's workspace is its and another agent's page shows", () => {
  const nova = pageUrl('/Users/ada/Agents/Nova');
  const tree = (url: string, dock = true) => ({ active: { workspace_id: 'W-2' }, windows: [{ workspaces: [{ panes: [{ surfaces: [surface('browser', url, 'surface:4', dock)] }] }] }] });
  const listed = (folder: string) => ({ workspaces: [{ id: 'W-1', current_directory: ADA }, { id: 'W-2', current_directory: folder }] });
  expect(followMove(tree(`${nova}#agent=Nova&view=jobs`), listed(`${ADA}/projects`), ADA)).toEqual({ ref: 'surface:4', url: `${PAGE}#view=jobs` });
  expect(followMove(tree(nova), listed(ADA), `${ADA}/`)).toEqual({ ref: 'surface:4', url: `${PAGE}#host=cmux` });
  expect(followMove(tree(nova), listed('/Users/ada/Agents/Ada2'), ADA), 'a sibling folder is not this home').toBeNull();
  expect(followMove(tree(nova), { workspaces: [{ id: 'W-1', current_directory: ADA }] }, ADA), 'only the workspace the operator is in counts').toBeNull();
  expect(followMove(tree(`${PAGE}#jobs`), listed(ADA), ADA), 'already here').toBeNull();
  expect(followMove(tree(nova, false), listed(ADA), ADA), 'a page in a pane, not the Dock, stays').toBeNull();
  expect(followMove(tree('https://example.com'), listed(ADA), ADA), 'not a sidebar page').toBeNull();
});

test('takes only well-formed clicks from the outbox', () => {
  expect(parseClicks('[{"n":1,"line":"messages decide later p-1"},{"n":2,"open":"file:///x/"},{"n":"3","line":"x"},{"line":"y"},5]')).toEqual([
    { n: 1, line: 'messages decide later p-1' }
  ]);
  expect(parseClicks('OK')).toEqual([]);
});

test('a click that opens a session opens in the operator’s workspace, asked only then; other clicks pass as they came', () => {
  const asked: string[] = [];
  const here = () => {
    asked.push('asked');
    return 'ws-1';
  };
  const place = (line: string, workspace: () => string | null = here) => placed(parseLine(line), workspace);
  expect(place('messages decide start p-1')).toMatchObject({ workspace: 'ws-1' });
  expect(place('session discuss task:lo-1')).toMatchObject({ workspace: 'ws-1' });
  expect(place('session look ai-news')).toMatchObject({ workspace: 'ws-1' });
  expect(asked).toHaveLength(3);
  expect(place('messages decide later p-1')).toEqual({ kind: 'messages', choice: 'later', id: 'p-1' });
  expect(place('open file:///Users/ada/Agents/Ada')).toEqual({ kind: 'open', href: 'file:///Users/ada/Agents/Ada' });
  expect(place('messages decide start p-1 --workspace=ws-9')).toMatchObject({ workspace: 'ws-9' });
  expect(asked, 'never asked for a click that needs no workspace').toHaveLength(3);
  expect(place('messages decide start p-1', () => null)).toEqual({ kind: 'messages', choice: 'start', id: 'p-1' });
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
