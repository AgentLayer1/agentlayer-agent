import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  CLI_COMMAND,
  cliFor,
  PLUGIN_SOURCE_ROOT,
  RUNTIME_DIR,
  dataDirOf,
  ownDataDir,
  pluginName,
  pluginRootAbove,
} from './naming';

describe('ownDataDir', () => {
  const homes: string[] = [];
  const homeWith = (dirs: Record<string, string>): string => {
    const home = realpathSync(mkdtempSync(resolve(tmpdir(), 'agentlayer-datadir-')));
    homes.push(home);
    Object.entries(dirs).forEach(([dir, versionJson]) => {
      mkdirSync(resolve(home, dir), { recursive: true });
      writeFileSync(resolve(home, dir, 'version.json'), versionJson);
    });
    return home;
  };
  const ours = JSON.stringify({ plugin: pluginName() });
  const other = JSON.stringify({ plugin: 'agent-other' });
  const unrecorded = JSON.stringify({ templateVersion: '0.6.4' });
  afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })));

  test('a .state recording this plugin is the data dir', () => {
    const home = homeWith({ [RUNTIME_DIR]: ours });
    expect(ownDataDir(home)).toBe(resolve(home, RUNTIME_DIR));
  });

  // The shared name proves nothing on its own: any agent or tool could have made it.
  test("an unrecorded or foreign .state is never this agent's", () => {
    expect(ownDataDir(homeWith({ [RUNTIME_DIR]: unrecorded }))).toBeUndefined();
    expect(ownDataDir(homeWith({ [RUNTIME_DIR]: other }))).toBeUndefined();
  });

  test('an empty plugin record is no record', () => {
    expect(ownDataDir(homeWith({ [RUNTIME_DIR]: JSON.stringify({ plugin: '' }) }))).toBeUndefined();
  });

  test('a home with no data dir yet writes to .state', () => {
    const home = homeWith({});
    expect(ownDataDir(home)).toBeUndefined();
    expect(dataDirOf(home)).toBe(resolve(home, RUNTIME_DIR));
  });
});

describe('pluginRootAbove', () => {
  const roots: string[] = [];
  afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

  test('finds the folder holding the manifest from any depth below it', () => {
    const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'plugin-root-')));
    roots.push(root);
    const deep = resolve(root, 'a', 'b', 'c');
    mkdirSync(deep, { recursive: true });
    mkdirSync(resolve(root, '.claude-plugin'));
    writeFileSync(resolve(root, '.claude-plugin', 'plugin.json'), '{}');
    expect(pluginRootAbove(deep)).toBe(root);
    expect(pluginRootAbove(root)).toBe(root);
  });

  test('throws when no folder above holds a manifest', () => {
    const bare = realpathSync(mkdtempSync(resolve(tmpdir(), 'plugin-root-bare-')));
    roots.push(bare);
    expect(() => pluginRootAbove(bare)).toThrow('plugin root');
  });

  test('this plugin runs from the folder that holds its skills and hooks', () => {
    expect(existsSync(resolve(PLUGIN_SOURCE_ROOT, 'skills'))).toBe(true);
    expect(existsSync(resolve(PLUGIN_SOURCE_ROOT, 'hooks'))).toBe(true);
  });
});

test("the CLI's command for a home hands a shell the home's path as written", () => {
  const home = `/tmp/Ada's "home" $HOME \`id\``;
  const shown = Bun.spawnSync(['sh', '-c', cliFor(home).replace(CLI_COMMAND, 'printenv AGENT_HOME')]);
  expect(shown.stdout.toString().trim()).toBe(home);
});
