import { expect, test } from 'bun:test';
import { activeWorkspace, folderIn, lineIn, pageSurface, parseOutbox } from './bridge';

const PAGE = 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html';
const surface = (type: string, url: string | null, ref: string) => ({ type, url, ref });
const TREE = {
  active: { workspace_id: '11111111-1111-1111-1111-111111111111', workspace_ref: 'workspace:2' },
  windows: [
    {
      workspaces: [
        { panes: [{ surfaces: [surface('terminal', null, 'surface:1'), surface('browser', `${PAGE}x`, 'surface:2')] }] },
        { panes: [{ surfaces: [surface('browser', `${PAGE}?host=cmux#jobs`, 'surface:3')] }] }
      ]
    }
  ]
};

test('finds the home’s page in any pane by its address, whatever follows it', () => {
  expect(pageSurface(TREE, PAGE)).toBe('surface:3');
  expect(pageSurface(TREE, 'file:///Users/ada/Agents/Nova/dashboard.sidebar.html')).toBeNull();
  expect(pageSurface(null, PAGE)).toBeNull();
  expect(activeWorkspace(TREE)).toBe('11111111-1111-1111-1111-111111111111');
  expect(activeWorkspace({})).toBeNull();
});

test('a Start opens in the operator’s workspace; other lines pass as they came', () => {
  expect(lineIn('messages decide start p-1', 'ws-1')).toBe('messages decide start p-1 --workspace=ws-1');
  expect(lineIn('messages decide later p-1', 'ws-1')).toBe('messages decide later p-1');
  expect(lineIn('messages decide start p-1 --workspace=ws-9', 'ws-1')).toBe('messages decide start p-1 --workspace=ws-9');
  expect(lineIn('messages decide start p-1', null)).toBe('messages decide start p-1');
});

test('takes only well-formed clicks from the outbox', () => {
  expect(parseOutbox('[{"n":1,"line":"messages decide later p-1"},{"n":2,"open":"file:///x/"},{"n":"3","line":"x"},{"line":"y"},5]')).toEqual([
    { n: 1, line: 'messages decide later p-1' },
    { n: 2, open: 'file:///x/' }
  ]);
  expect(parseOutbox('OK')).toEqual([]);
});

test('opens only the home’s folder and its projects’', () => {
  const data = { folder: 'file:///Users/ada/Agents/Ada', projects: [{ folder: 'file:///Users/ada/Agents/Ada/projects/x' }] };
  expect(folderIn('file:///Users/ada/Agents/Ada/projects/x', data)).toBe('/Users/ada/Agents/Ada/projects/x');
  expect(folderIn('file:///Users/ada/Agents/Ada', data)).toBe('/Users/ada/Agents/Ada');
  expect(folderIn('file:///Users/ada/Downloads', data)).toBeNull();
  expect(folderIn('file:///Users/ada/Agents/Ada', null)).toBeNull();
});
