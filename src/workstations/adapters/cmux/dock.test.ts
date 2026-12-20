import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CmuxCall } from './app';
import { dockControl, dockHasPage, showInDock, withAgentControl, writeDockControl } from './dock';

const ADA = { name: 'Ada', page: 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html' };
const NOVA = { name: 'Nova', page: 'file:///Users/ada/Agents/Nova/dashboard.sidebar.html' };
const controlsOf = (merged: ReturnType<typeof withAgentControl>): unknown => ('text' in merged ? JSON.parse(merged.text).controls : null);

test('each agent gets a control of its own, after the controls already there', () => {
  const theirs = { id: 'git', title: 'Git', command: 'lazygit' };
  const added = withAgentControl(JSON.stringify({ controls: [theirs], extra: 1 }), ADA);
  expect(added.kind).toBe('write');
  const config = 'text' in added ? JSON.parse(added.text) : null;
  expect(config).toEqual({ controls: [theirs, dockControl('agentlayer-ada', ADA)], extra: 1 });
  expect(dockControl('agentlayer-ada', ADA)).toEqual({ id: 'agentlayer-ada', title: 'Ada', type: 'browser', url: `${ADA.page}#host=cmux`, chrome: false });
  expect(withAgentControl(JSON.stringify(config), ADA)).toEqual({ kind: 'present' });
  expect(controlsOf(withAgentControl(JSON.stringify(config), NOVA))).toEqual([theirs, dockControl('agentlayer-ada', ADA), dockControl('agentlayer-nova', NOVA)]);
  expect(controlsOf(withAgentControl(null, ADA))).toEqual([dockControl('agentlayer-ada', ADA)]);
  expect(withAgentControl('{}', ADA).kind).toBe('write');
  expect(withAgentControl('{ not json', ADA)).toEqual({ kind: 'unreadable' });
  expect(withAgentControl('{"controls": 3}', ADA)).toEqual({ kind: 'unreadable' });
});

test("the shared control an earlier install added becomes its agent's own, in its place; another agent's is left for that agent", () => {
  const shared = (page: string) => ({ id: 'agentlayer-sidebar', title: 'Agents', type: 'browser', url: `${page}#host=cmux`, chrome: false });
  const git = { id: 'git' };
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: [shared(ADA.page), git] }), ADA))).toEqual([dockControl('agentlayer-ada', ADA), git]);
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: [shared(ADA.page), git] }), NOVA))).toEqual([shared(ADA.page), git, dockControl('agentlayer-nova', NOVA)]);
});

test('keeps an own control the operator retitled, and two agents of one name apart', () => {
  const retitled = { ...dockControl('agentlayer-ada', ADA), title: '🦊 Ada' };
  expect(withAgentControl(JSON.stringify({ controls: [retitled] }), ADA)).toEqual({ kind: 'present' });
  const other = { name: 'Ada', page: 'file:///Users/ada/Work/Ada/dashboard.sidebar.html' };
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: [retitled] }), other))).toEqual([retitled, dockControl('agentlayer-ada-2', other)]);
  const twice = [dockControl('agentlayer-ada', ADA), { ...dockControl('agentlayer-ada-2', ADA) }];
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: twice }), ADA)), 'a page listed twice is listed once').toEqual([dockControl('agentlayer-ada', ADA)]);
  const sidebar = { name: 'Sidebar', page: 'file:///Users/ada/Agents/Sidebar/dashboard.sidebar.html' };
  const placed = withAgentControl(null, sidebar);
  expect(controlsOf(placed), 'the old shared id is never given out').toEqual([dockControl('agentlayer-sidebar-2', sidebar)]);
  expect(withAgentControl('text' in placed ? placed.text : null, sidebar), 'so its control stays put').toEqual({ kind: 'present' });
});

test('writes the Dock config, backing up the one there first, and leaves it alone after', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(path, JSON.stringify({ controls: [] }));
    expect(dockHasPage(ADA.page, path)).toBe(false);
    expect(writeDockControl(ADA, path, new Date('2026-12-20T11:02:03Z'))).toBe('written');
    expect(readdirSync(dir).toSorted()).toEqual(['dock.json', 'dock.json.bak-20261220-110203']);
    expect(JSON.parse(readFileSync(path, 'utf8')).controls).toEqual([dockControl('agentlayer-ada', ADA)]);
    expect(writeDockControl(ADA, path)).toBe('present');
    expect(readdirSync(dir)).toHaveLength(2);
    expect(dockHasPage(ADA.page, path)).toBe(true);
    expect(dockHasPage(NOVA.page, path)).toBe(false);
    expect(dockHasPage(ADA.page, join(dir, 'missing.json'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("docks this agent's page in this window unless it is there already, and shows the Dock either way", () => {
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
  const mine = cmux(tree(`${ADA.page}#jobs`, true));
  expect(showInDock(ADA, mine.call)).toBe('already');
  expect(mine.calls.slice(1)).toEqual([['right-sidebar', 'set', 'dock']]);
  const another = cmux(tree(`${NOVA.page}#host=cmux`, true));
  expect(showInDock(ADA, another.call), "another agent's tab is no reason not to add this one").toBe('shown');
  expect(another.calls[1]).toEqual(['new-surface', '--type', 'browser', '--placement', 'dock', '--url', `${ADA.page}#host=cmux`]);
  expect(showInDock(ADA, cmux(tree(`${ADA.page}#host=cmux`, false)).call), 'a page in a pane is not in the Dock').toBe('shown');
  expect(showInDock(ADA, cmux('garbled', false).call)).toBe('failed');
});
