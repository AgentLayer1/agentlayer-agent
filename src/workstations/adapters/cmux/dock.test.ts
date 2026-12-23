import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CmuxCall } from './app';
import { dockControl, dockHasPage, openInDock, restoreDockConfig, withAgentControl, writeDockControl } from './dock';

const ADA = { name: 'Ada', page: 'file:///Users/ada/Agents/Ada/dashboard.sidebar.html' };
const NOVA = { name: 'Nova', page: 'file:///Users/ada/Agents/Nova/dashboard.sidebar.html' };
// A test's agent lives in `home` beside the Dock config, and its backups are the only thing written there.
const backupsIn = (dir: string): string[] => {
  const updates = join(dir, 'home', '.state', 'updates');
  return existsSync(updates) ? readdirSync(updates).toSorted() : [];
};
const stampOf = (name = ''): string => name.replace(/-[^-]+$/, '');
const backupText = (dir: string, name = ''): string => readFileSync(join(dir, 'home', '.state', 'updates', name, 'dock.json'), 'utf8');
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

test('keeps an own control the operator retitled, and two agents of one name apart', () => {
  const retitled = { ...dockControl('agentlayer-ada', ADA), title: '🦊 Ada' };
  expect(withAgentControl(JSON.stringify({ controls: [retitled] }), ADA)).toEqual({ kind: 'present' });
  const other = { name: 'Ada', page: 'file:///Users/ada/Work/Ada/dashboard.sidebar.html' };
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: [retitled] }), other))).toEqual([retitled, dockControl('agentlayer-ada-2', other)]);
  const twice = [dockControl('agentlayer-ada', ADA), { ...dockControl('agentlayer-ada-2', ADA) }];
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: twice }), ADA)), 'a page listed twice is listed once').toEqual([dockControl('agentlayer-ada', ADA)]);
});

test('writes the Dock config, backing up the one there first, and leaves it alone after', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(path, JSON.stringify({ controls: [] }));
    expect(dockHasPage(ADA.page, path)).toBe(false);
    expect(writeDockControl(ADA, join(dir, 'home'), path, new Date('2026-12-20T11:02:03Z'))).toBe('written');
    expect(readdirSync(dir).toSorted(), 'nothing is left beside the config').toEqual(['dock.json', 'home']);
    expect(backupsIn(dir).map(stampOf)).toEqual(['cmux-dock-20261220-110203']);
    expect(backupText(dir, backupsIn(dir)[0])).toBe('{"controls":[]}');
    expect(JSON.parse(readFileSync(path, 'utf8')).controls).toEqual([dockControl('agentlayer-ada', ADA)]);
    expect(writeDockControl(ADA, join(dir, 'home'), path)).toBe('present');
    expect(backupsIn(dir)).toHaveLength(1);
    expect(dockHasPage(ADA.page, path)).toBe(true);
    expect(dockHasPage(NOVA.page, path)).toBe(false);
    expect(dockHasPage(ADA.page, join(dir, 'missing.json'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// cmux as far as reopening meets it: a Dock rebuilds from the config when shown after the config went away and came back.
const fakeCmux = (path: string, docked: boolean, { inside = true, loading = false } = {}) => {
  const state = { docked, sawMissing: false, rebuilt: false };
  const calls: string[][] = [];
  // As cmux 0.65.2's tree lists a tab: no id, a ref new for every tab it makes, and no url while its page loads.
  const tab = (ref: string, url: string, title: string) => ({ type: 'browser', ref, url, title, dock_scope: 'global' });
  const page = `${ADA.page}#host=cmux`;
  const nova = () => tab(state.rebuilt ? 'surface:104' : 'surface:101', `${NOVA.page}#host=cmux`, 'Nova');
  const ada = () => (state.docked ? [tab(state.rebuilt ? 'surface:105' : 'surface:102', loading ? '' : page, 'Ada')] : []);
  const window = (ref: string, surfaces: unknown[]) => ({ ref, workspaces: [{ panes: [{ surfaces }] }] });
  // The window the operator is in, and another whose Dock always has the tab, which mustn't count.
  const tree = () =>
    JSON.stringify({ active: { window_ref: 'window:1' }, windows: [window('window:1', [nova(), ...ada()]), window('window:2', [tab('surface:109', page, 'Ada')])] });
  const call = (args: string[]): CmuxCall => {
    calls.push(args);
    if (!inside) {
      return { ok: false, output: 'no socket' };
    }
    if (args.join(' ') === '--json tree --all') {
      return { ok: true, output: tree() };
    }
    if (args[0] === '--json') {
      return { ok: true, output: '{}' };
    }
    if (args.join(' ') === 'right-sidebar set dock') {
      state.sawMissing ||= !existsSync(path);
      state.rebuilt ||= state.sawMissing && existsSync(path);
      state.docked ||= state.rebuilt;
    }
    return { ok: true, output: '' };
  };
  return { calls, reach: { call, wait: () => undefined, path } };
};

test("brings this agent's tab back by rebuilding the Dock from its config, and leaves a tab that's there alone", () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-open-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(path, JSON.stringify({ controls: [dockControl('agentlayer-ada', ADA)] }));
    const closed = fakeCmux(path, false);
    expect(openInDock(ADA, join(dir, 'home'), closed.reach)).toBe('reopening');
    expect(readdirSync(dir), 'the config is back where it was').toEqual(['dock.json']);
    expect(closed.calls.filter((args) => args[0] === 'right-sidebar').map((args) => args.at(-1))).toEqual(['files', 'dock', 'files', 'dock']);
    expect(openInDock(ADA, join(dir, 'home'), closed.reach), 'the next run finds the rebuilt tab').toBe('already');

    const open = fakeCmux(path, true);
    expect(openInDock(ADA, join(dir, 'home'), open.reach)).toBe('already');
    expect(open.calls, 'nothing is rebuilt').toEqual([['--json', 'tree', '--all'], ['right-sidebar', 'set', 'dock']]);
    const loading = fakeCmux(path, true, { loading: true });
    expect(openInDock(ADA, join(dir, 'home'), loading.reach), 'known by its name while its page loads').toBe('already');
    expect(loading.calls).toHaveLength(2);

    const namesake = { name: 'Ada', page: 'file:///Users/ada/Work/Ada/dashboard.sidebar.html' };
    expect(openInDock(namesake, join(dir, 'home'), fakeCmux(path, true).reach), "another Ada's loaded tab isn't this one").toBe('reopening');

    expect(openInDock(ADA, join(dir, 'home'), fakeCmux(path, false, { inside: false }).reach), 'outside cmux').toBe('outside');
    expect(readdirSync(dir)).toEqual(['dock.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a config a run cut short left aside is put back', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-open-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(`${path}.agentlayer-reload`, '{"controls":[]}');
    restoreDockConfig(join(dir, 'home'), path);
    expect(readdirSync(dir)).toEqual(['dock.json']);
    expect(readFileSync(path, 'utf8')).toBe('{"controls":[]}');
    restoreDockConfig(join(dir, 'home'), path);
    expect(readdirSync(dir), 'nothing to restore: nothing changes').toEqual(['dock.json']);

    writeFileSync(`${path}.agentlayer-reload`, '{"controls":["mine"]}');
    restoreDockConfig(join(dir, 'home'), path, new Date('2026-12-21T01:02:03Z'));
    expect(readdirSync(dir).toSorted(), 'a config made since stays').toEqual(['dock.json', 'home']);
    expect(readFileSync(path, 'utf8')).toBe('{"controls":[]}');
    expect(backupText(dir, backupsIn(dir)[0]), 'the one left aside is kept as a backup').toBe('{"controls":["mine"]}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backups never replace one another, and a write recovers a config left aside first', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-backup-'));
  const path = join(dir, 'dock.json');
  const now = new Date('2026-12-21T01:02:03Z');
  try {
    writeFileSync(`${path}.agentlayer-reload`, '{"controls":[{"id":"original"}]}');
    writeFileSync(path, '{"controls":[]}');
    expect(writeDockControl(ADA, join(dir, 'home'), path, now)).toBe('written');
    const backups = backupsIn(dir);
    expect(backups.map(stampOf)).toEqual(['cmux-dock-20261221-010203', 'cmux-dock-20261221-010203']);
    expect(backups.map((name) => backupText(dir, name)).toSorted()).toEqual(['{"controls":[]}', '{"controls":[{"id":"original"}]}']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a config written while the Dock reloads stays, and the one set aside is kept as a backup', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-meanwhile-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(path, JSON.stringify({ controls: [dockControl('agentlayer-ada', ADA)] }));
    const cmux = fakeCmux(path, false);
    const wait = (): void => {
      if (!existsSync(path)) {
        writeFileSync(path, '{"controls":["new"]}');
      }
    };
    expect(openInDock(ADA, join(dir, 'home'), { ...cmux.reach, wait })).toBe('reopening');
    expect(readFileSync(path, 'utf8')).toBe('{"controls":["new"]}');
    expect(backupsIn(dir).map((name) => JSON.parse(backupText(dir, name)).controls[0].id)).toEqual(['agentlayer-ada']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the operator's own controls are never taken for the agent's, and a terminal is never its tab", () => {
  const mine = { id: 'mine', title: 'My view', type: 'browser', url: ADA.page };
  expect(controlsOf(withAgentControl(JSON.stringify({ controls: [mine] }), ADA)), 'kept beside the agent’s own').toEqual([mine, dockControl('agentlayer-ada', ADA)]);
  const idless = { type: 'browser', url: ADA.page };
  expect(withAgentControl(JSON.stringify({ controls: [idless] }), ADA).kind).toBe('write');
  const dir = mkdtempSync(resolve(tmpdir(), 'dock-terminal-'));
  const path = join(dir, 'dock.json');
  try {
    writeFileSync(path, '{"controls":[]}');
    const terminal = { type: 'terminal', ref: 'surface:7', title: 'Ada', dock_scope: 'global' };
    const tree = JSON.stringify({ windows: [{ ref: 'window:1', workspaces: [{ panes: [{ surfaces: [terminal] }] }] }] });
    const call = (args: string[]): CmuxCall => ({ ok: true, output: args.join(' ') === '--json tree --all' ? tree : '' });
    expect(openInDock(ADA, join(dir, 'home'), { call, wait: () => undefined, path })).toBe('reopening');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
