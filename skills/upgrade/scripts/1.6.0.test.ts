import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pluginName } from '../../../src/shared/naming';

const SCRIPT = resolve(import.meta.dir, '1.6.0.ts');
const TEMPLATE_MANAGER = JSON.parse(readFileSync(resolve(import.meta.dir, '../../../install/templates/cmux.json'), 'utf8')).actions.manager;

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const write = (path: string, content: unknown): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
};

const machine = () => {
  const root = mkdtempSync(join(tmpdir(), 'migrate-160-'));
  roots.push(root);
  const user = join(root, 'user');
  const agent = (name: string): string => {
    const home = join(root, 'Agents', name);
    write(join(home, 'IDENTITY.md'), `# Identity\n\n- **Name:** ${name}\n`);
    return home;
  };
  const page = (home: string): string => pathToFileURL(join(home, 'dashboard.sidebar.html')).href;
  const dock = join(user, '.config', 'cmux', 'dock.json');
  const settings = join(user, '.config', 'cmux', 'cmux.json');
  const manager = join(user, '.config', 'cmux', 'sidebars', 'manager.js');
  const state = join(root, 'state');
  const served = join(root, 'served-manager.js');
  write(served, '/* cmux manager */\n');
  const run = (home: string, managerUrl = pathToFileURL(served).href) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_')));
    const result = spawnSync('bun', [SCRIPT], {
      env: { ...env, HOME: user, AGENT_HOME: home, AGENT_STATE_HOME: state, AGENT_UPGRADE_OPTIONS: JSON.stringify({ managerUrl }) },
      encoding: 'utf-8'
    });
    return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}');
  };
  return { user, agent, page, dock, settings, manager, state, run };
};

const controls = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')).controls;

describe('1.6.0 migration', () => {
  test("the shared Dock control becomes its agent's own; each other agent adds its own when it upgrades", () => {
    const { agent, page, dock, run, user } = machine();
    const [ada, nova] = [agent('Ada'), agent('Nova')];
    const git = { id: 'git', command: 'lazygit' };
    write(dock, { controls: [{ id: 'agentlayer-sidebar', title: 'Agents', type: 'browser', url: `${page(ada)}#host=cmux`, chrome: false }, git] });

    expect(run(nova).dock).toBe('written');
    const own = (id: string, title: string, home: string) => ({ id, title, type: 'browser', url: `${page(home)}#host=cmux`, chrome: false });
    expect(controls(dock), "Nova's upgrade leaves Ada's for Ada").toEqual([
      { id: 'agentlayer-sidebar', title: 'Agents', type: 'browser', url: `${page(ada)}#host=cmux`, chrome: false },
      git,
      own('agentlayer-nova', 'Nova', nova)
    ]);
    expect(run(ada).dock).toBe('written');
    expect(controls(dock)).toEqual([own('agentlayer-ada', 'Ada', ada), git, own('agentlayer-nova', 'Nova', nova)]);
    expect(run(ada).dock, 'a second run changes nothing').toBe('present');
    expect(readdirSync(join(user, '.config', 'cmux')).filter((name) => name.startsWith('dock.json.bak-')).length).toBeGreaterThan(0);
  });

  test('a Mac whose Dock opens no sidebar gets no control', () => {
    const { agent, dock, run } = machine();
    const ada = agent('Ada');
    expect(run(ada).dock).toBe('unused');
    expect(existsSync(dock)).toBe(false);
    write(dock, { controls: [{ id: 'git', command: 'lazygit' }] });
    expect(run(ada).dock).toBe('unused');
    expect(controls(dock)).toEqual([{ id: 'git', command: 'lazygit' }]);
  });

  test('switches a retired Manager button to the cmux Manager, backed up, and downloads the Manager once', () => {
    const { agent, settings, manager, run, user } = machine();
    const ada = agent('Ada');
    write(settings, { actions: { claude: { command: 'claude' }, manager: { type: 'command', command: 'cmux right-sidebar set dock && exit', title: 'Agents' } }, ui: { x: 1 } });
    const first = run(ada);
    expect(first).toMatchObject({ ok: true, managerButton: 'switched', managerSidebar: 'downloaded' });
    expect(first.next).toContain('Reload cmux’s settings from a cmux tab: cmux reload-config');
    const saved = JSON.parse(readFileSync(settings, 'utf8'));
    expect(saved).toEqual({ actions: { claude: { command: 'claude' }, manager: TEMPLATE_MANAGER }, ui: { x: 1 } });
    expect(TEMPLATE_MANAGER.command).toBe('cmux right-sidebar set custom manager && exit');
    expect(readFileSync(manager, 'utf8')).toBe('/* cmux manager */\n');
    expect(readdirSync(join(user, '.config', 'cmux')).some((name) => name.startsWith('cmux.json.bak-'))).toBe(true);
    expect(run(ada)).toMatchObject({ managerButton: 'kept', managerSidebar: 'present' });
  });

  test("the native sidebar's button is retired too; the operator's own command stays theirs, and nothing downloads for it", () => {
    const { agent, settings, manager, run } = machine();
    const ada = agent('Ada');
    write(settings, { actions: { manager: { command: 'cmux right-sidebar set custom agentlayer && exit' } } });
    expect(run(ada).managerButton).toBe('switched');
    write(settings, { actions: { manager: { command: 'cmux right-sidebar set custom mine && exit' } } });
    rmSync(manager);
    expect(run(ada)).toMatchObject({ managerButton: 'kept', managerSidebar: 'unused' });
    expect(existsSync(manager)).toBe(false);
  });

  test('a failed download leaves no file and hands over the curl', () => {
    const { agent, settings, manager, run } = machine();
    const ada = agent('Ada');
    write(settings, { actions: { manager: { command: 'cmux right-sidebar set dock && exit' } } });
    const report = run(ada, pathToFileURL('/nonexistent/manager.js').href);
    expect(report.managerSidebar).toBe('failed');
    expect(existsSync(manager)).toBe(false);
    expect(readdirSync(dirname(manager))).toEqual([]);
    expect(report.next.at(-1)).toContain('curl -fsSL https://raw.githubusercontent.com/AgentLayer1/cmux-custom-manager/main/dist/manager.js');
  });

  test('a cmux.json that isn’t JSON is left as it is', () => {
    const { agent, settings, run } = machine();
    write(settings, '{ "actions": // mine\n }');
    expect(run(agent('Ada'))).toMatchObject({ ok: true, managerButton: 'unreadable', managerSidebar: 'unused' });
    expect(readFileSync(settings, 'utf8')).toBe('{ "actions": // mine\n }');
  });

  test("deletes the picker's roster, once", () => {
    const { agent, state, run } = machine();
    const roster = join(state, pluginName(), 'sidebar', 'agents.js');
    write(roster, 'agentPanel.roster([]);\n');
    const ada = agent('Ada');
    expect(run(ada).roster).toBe('deleted');
    expect(existsSync(dirname(roster))).toBe(false);
    expect(run(ada).roster).toBe('none');
  });
});
