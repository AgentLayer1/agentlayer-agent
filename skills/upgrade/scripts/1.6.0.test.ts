import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCRIPT = resolve(import.meta.dir, '1.6.0.ts');
const TEMPLATE_MANAGER = JSON.parse(readFileSync(resolve(import.meta.dir, '../../../install/templates/cmux.json'), 'utf8')).actions.manager;
const RETIRED = 'cmux right-sidebar set custom agentlayer && exit';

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
  const cmux = join(user, '.config', 'cmux');
  const agent = (name: string): string => {
    const home = join(root, 'Agents', name);
    write(join(home, 'IDENTITY.md'), `# Identity\n\n- **Name:** ${name}\n`);
    return home;
  };
  const page = (home: string): string => pathToFileURL(join(home, 'dashboard.sidebar.html')).href;
  const served = join(root, 'served-manager.js');
  write(served, '/* cmux manager */\n');
  const run = (home: string, managerUrl = pathToFileURL(served).href) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_')));
    const result = spawnSync('bun', [SCRIPT], {
      env: { ...env, HOME: user, AGENT_HOME: home, AGENT_UPGRADE_OPTIONS: JSON.stringify({ managerUrl }) },
      encoding: 'utf-8'
    });
    return { exit: result.status, ...JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') };
  };
  return {
    cmux,
    agent,
    page,
    dock: join(cmux, 'dock.json'),
    settings: join(cmux, 'cmux.json'),
    native: join(cmux, 'sidebars', 'agentlayer.js'),
    manager: join(cmux, 'sidebars', 'manager.js'),
    run
  };
};

const controls = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')).controls;
const control = (id: string, title: string, url: string) => ({ id, title, type: 'browser', url: `${url}#host=cmux`, chrome: false });

describe('1.6.0 migration', () => {
  test('a Mac on the native sidebar: each home gets its Dock tab, the Sessions button, the Manager, and the old file goes', () => {
    const { agent, page, dock, settings, native, manager, run, cmux } = machine();
    const [ada, nova] = [agent('Ada'), agent('Nova')];
    write(native, '/* agentlayer sidebar */');
    write(settings, { actions: { claude: { command: 'claude' }, manager: { type: 'command', command: RETIRED, title: 'Manager' } }, ui: { x: 1 } });

    const first = run(ada);
    expect(first).toMatchObject({ ok: true, exit: 0, dock: 'written', managerButton: 'switched', managerSidebar: 'downloaded', nativeSidebar: 'deleted' });
    expect(first.next.join('\n')).toContain(`workstations sidebar install --home="${ada}"`);
    expect(first.next.join('\n')).toContain('cmux reload-config');
    expect(controls(dock)).toEqual([control('agentlayer-ada', 'Ada', page(ada))]);
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ actions: { claude: { command: 'claude' }, manager: TEMPLATE_MANAGER }, ui: { x: 1 } });
    expect(TEMPLATE_MANAGER.command).toBe('cmux right-sidebar set custom manager && exit');
    expect(readFileSync(manager, 'utf8')).toBe('/* cmux manager */\n');
    expect(existsSync(native)).toBe(false);
    expect(readdirSync(cmux).filter((name) => name.includes('.bak')), 'no backup is left beside the settings').toEqual([]);
    const updates = join(ada, '.state', 'updates');
    const [backup = ''] = readdirSync(updates);
    expect(JSON.parse(readFileSync(join(updates, backup, 'cmux.json'), 'utf8')).actions.manager.command).toBe(RETIRED);

    // The native file is gone by now: the Dock config Ada's upgrade wrote is the sign Nova's home goes by.
    expect(run(nova)).toMatchObject({ ok: true, dock: 'written', managerButton: 'kept', managerSidebar: 'present', nativeSidebar: 'none' });
    expect(controls(dock)).toEqual([control('agentlayer-ada', 'Ada', page(ada)), control('agentlayer-nova', 'Nova', page(nova))]);

    const again = run(ada);
    expect(again, 'a second run changes nothing').toMatchObject({ ok: true, dock: 'present', managerButton: 'kept', managerSidebar: 'present', nativeSidebar: 'none' });
    expect(again.next).toEqual([]);
  });

  test('a Mac that never used the sidebar gets no Dock tab, and the operator’s own button stays theirs', () => {
    const { agent, dock, settings, manager, run } = machine();
    write(settings, { actions: { manager: { command: 'cmux right-sidebar set custom mine && exit' } } });
    expect(run(agent('Ada'))).toMatchObject({ ok: true, dock: 'unused', managerButton: 'kept', managerSidebar: 'unused', nativeSidebar: 'none' });
    expect(existsSync(dock)).toBe(false);
    expect(existsSync(manager)).toBe(false);
  });

  test('a failed download leaves no file and hands over the curl', () => {
    const { agent, settings, manager, run } = machine();
    write(settings, { actions: { manager: { command: RETIRED } } });
    const report = run(agent('Ada'), pathToFileURL('/nonexistent/manager.js').href);
    expect(report).toMatchObject({ managerButton: 'switched', managerSidebar: 'failed' });
    expect(existsSync(dirname(manager)), 'nothing left behind, not even the folder').toBe(false);
    expect(report.next.at(-1)).toContain('curl -fsSL file:///nonexistent/manager.js');
  });

  test('a cmux.json that isn’t JSON is left as it is', () => {
    const { agent, settings, run } = machine();
    write(settings, '{ "actions": // mine\n }');
    expect(run(agent('Ada'))).toMatchObject({ ok: true, managerButton: 'unreadable', managerSidebar: 'unused' });
    expect(readFileSync(settings, 'utf8')).toBe('{ "actions": // mine\n }');
  });

  test('a step that fails is reported, and the others still run', () => {
    const { agent, dock, settings, native, run } = machine();
    write(native, '/* agentlayer sidebar */');
    write(settings, { actions: { manager: { command: RETIRED } } });
    mkdirSync(dock, { recursive: true });
    const report = run(agent('Ada'));
    expect(report).toMatchObject({ ok: false, exit: 1, dock: 'failed', managerButton: 'switched', managerSidebar: 'downloaded', nativeSidebar: 'kept' });
    expect(report.errors[0]).toStartWith('dock:');
    expect(report.next).toContain('The toolbar’s Sessions button now opens the cmux Manager. Reload cmux’s settings from a cmux tab: cmux reload-config');
  });

  test('a Dock config it can’t read fails the run, and keeps what a run after the fix needs', () => {
    const { agent, page, dock, settings, native, run } = machine();
    const [ada, nova] = [agent('Ada'), agent('Nova')];
    write(native, '/* agentlayer sidebar */');
    write(settings, { actions: { manager: { command: RETIRED } } });
    write(dock, '{ "controls": // mine\n }');
    const failed = run(ada);
    expect(failed).toMatchObject({ ok: false, exit: 1, dock: 'unreadable', managerButton: 'switched', nativeSidebar: 'kept' });
    expect(failed.errors[0]).toStartWith('dock:');
    expect(existsSync(native)).toBe(true);

    write(dock, { controls: [] });
    expect(run(ada), 'run again once fixed').toMatchObject({ ok: true, dock: 'written', nativeSidebar: 'deleted' });
    expect(run(nova)).toMatchObject({ ok: true, dock: 'written' });
    expect(controls(dock)).toEqual([control('agentlayer-ada', 'Ada', page(ada)), control('agentlayer-nova', 'Nova', page(nova))]);
  });
});
