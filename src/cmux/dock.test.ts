import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CmuxCall } from './app';
import { dockControl, seedDock, showInDock, withSidebarControl } from './dock';

const PAGE = 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html';
const CONTROL = dockControl(PAGE);

test('adds the sidebar once to a Dock config, after the controls already there', () => {
  const theirs = { id: 'git', title: 'Git', command: 'lazygit' };
  const added = withSidebarControl(JSON.stringify({ controls: [theirs], extra: 1 }), CONTROL);
  expect(added.kind).toBe('add');
  const config = 'text' in added ? JSON.parse(added.text) : null;
  expect(config).toEqual({ controls: [theirs, CONTROL], extra: 1 });
  expect(withSidebarControl(JSON.stringify(config), CONTROL)).toEqual({ kind: 'present' });
  expect(withSidebarControl(null, CONTROL)).toEqual({ kind: 'add', text: `${JSON.stringify({ controls: [CONTROL] }, null, 2)}\n` });
  expect(withSidebarControl('{}', CONTROL).kind).toBe('add');
  expect(withSidebarControl('{ not json', CONTROL)).toEqual({ kind: 'unreadable' });
  expect(withSidebarControl('{"controls": 3}', CONTROL)).toEqual({ kind: 'unreadable' });
  expect(CONTROL).toMatchObject({ type: 'browser', url: `${PAGE}#host=cmux`, chrome: false });
});

test('seeds the Dock config, backing up the one there first, and leaves it alone after', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(path, JSON.stringify({ controls: [] }));
    expect(seedDock(PAGE, path, new Date('2026-12-20T11:02:03Z'))).toBe('added');
    expect(readdirSync(dir).toSorted()).toEqual(['dock.json', 'dock.json.bak-20261220-110203']);
    expect(JSON.parse(readFileSync(path, 'utf8')).controls).toEqual([CONTROL]);
    expect(seedDock(PAGE, path)).toBe('present');
    expect(readdirSync(dir)).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('docks the page in this window unless an agent’s sidebar is docked there already', () => {
  const tree = (url: string, dock: boolean) =>
    JSON.stringify({ windows: [{ workspaces: [{ panes: [{ surfaces: [{ type: 'browser', ref: 'surface:1', url, ...(dock ? { dock_scope: 'global' } : {}) }] }] }] }] });
  const cmux = (listed: string, accepts = true) => {
    const calls: string[][] = [];
    const call = (args: string[]): CmuxCall => {
      calls.push(args);
      return args[0] === '--json' ? { ok: true, output: listed } : { ok: accepts, output: '' };
    };
    return { calls, call };
  };
  const docked = cmux(tree('file:///Users/ada/Agents/Nova/dashboard.sidebar.html#jobs', true));
  expect(showInDock(PAGE, docked.call)).toBe('already');
  expect(docked.calls).toHaveLength(1);
  const inPane = cmux(tree(`${PAGE}#host=cmux`, false));
  expect(showInDock(PAGE, inPane.call)).toBe('shown');
  expect(inPane.calls.at(-1)).toEqual(['new-surface', '--type', 'browser', '--placement', 'dock', '--url', `${PAGE}#host=cmux`]);
  expect(showInDock(PAGE, cmux('garbled', false).call)).toBe('failed');
});
