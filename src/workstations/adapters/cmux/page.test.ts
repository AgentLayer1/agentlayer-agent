import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import { activeWorkspace, activeWindow, browsersIn, followMove, pageSurface } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl, parseClicks } from '../../../../mods/workstations/page';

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
