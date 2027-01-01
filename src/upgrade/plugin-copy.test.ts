import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installOf } from './install';
import { codexMarketplaceOf, copiedFrom, fetchedSince, pluginCopyOf, refreshPluginCopy } from './plugin-copy';

let root = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-copy-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const codexDir = (): string => join(root, 'codex');
const cached = (version: string, marketplace = 'acme'): string => {
  const dir = join(codexDir(), 'plugins', 'cache', marketplace, 'agentlayer', version);
  put(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'agentlayer', version }));
  put(join(dir, 'src', 'cli.ts'), `// ${version}`);
  put(join(dir, 'node_modules', 'theirs.js'), '');
  return dir;
};
const install = async (dir: string) => {
  put(join(dir, 'node_modules', 'ours.js'), '');
  return { ok: true, message: '', stderr: '' };
};
const refresh = (source: string, more: Partial<Parameters<typeof refreshPluginCopy>[0]> = {}) =>
  refreshPluginCopy({ source, userHome: root, codexDir: codexDir(), install, ...more });
const code = (): string => readFileSync(join(pluginCopyOf(root), 'src', 'cli.ts'), 'utf-8');
const beside = (): string[] => readdirSync(dirname(pluginCopyOf(root))).toSorted();

test('copies the version Codex chose with packages of its own, and a second run changes nothing', async () => {
  const source = cached('1.0.0');
  expect(await refresh(source)).toMatchObject({ ok: true, changed: true, version: '1.0.0' });
  expect(code()).toBe('// 1.0.0');
  expect(readdirSync(join(pluginCopyOf(root), 'node_modules'))).toEqual(['ours.js']);
  expect(copiedFrom(root)).toBe('acme');
  expect(await refresh(source)).toMatchObject({ ok: true, changed: false });
  rmSync(source, { recursive: true });
  expect(code(), 'Codex deleted its folder').toBe('// 1.0.0');
});

test('an update replaces it whole and leaves nothing beside it', async () => {
  await refresh(cached('1.0.0'));
  put(join(pluginCopyOf(root), 'src', 'gone.ts'), '');
  expect(await refresh(cached('1.1.0'))).toMatchObject({ ok: true, changed: true, version: '1.1.0' });
  expect(code()).toBe('// 1.1.0');
  expect(existsSync(join(pluginCopyOf(root), 'src', 'gone.ts'))).toBe(false);
  expect(beside()).toEqual(['plugin', 'plugin.json']);
});

test('a failed install leaves the old copy working', async () => {
  await refresh(cached('1.0.0'));
  const failed = await refresh(cached('1.1.0'), {
    install: async () => ({
      ok: false,
      message: 'bun install failed (exit 1).',
      stderr: 'bun install v1\n\nError: Download failed: no network\nerror: postinstall script exited with 1'
    })
  });
  expect(failed).toMatchObject({
    ok: false,
    version: '1.0.0',
    message: expect.stringContaining('failed (exit 1). Error: Download failed: no network')
  });
  expect(code()).toBe('// 1.0.0');
  expect(beside()).toEqual(['plugin', 'plugin.json']);
});

test('copies from nowhere else: another marketplace, a clone, another plugin, or a folder outside Codex', async () => {
  await refresh(cached('1.0.0'));
  expect((await refresh(cached('9.0.0', 'other'))).message).toContain('comes from acme');
  put(join(codexDir(), 'config.toml'), '[marketplaces.acme]\nsource_type = "local"\nsource = "/code/plugin"\n');
  expect((await refresh(cached('2.0.0'))).message).toContain('your own clone at /code/plugin');
  put(join(root, 'elsewhere', '.claude-plugin', 'plugin.json'), '{"name":"agentlayer","version":"9.0.0"}');
  expect((await refresh(join(root, 'elsewhere'))).ok).toBe(false);
  expect(
    codexMarketplaceOf(join(codexDir(), 'plugins', 'cache', 'acme', 'another', '1.0.0'), codexDir())
  ).toBeUndefined();
  expect(code()).toBe('// 1.0.0');
});

test('clears what a run that was cut off left, and not one that may still be going', async () => {
  const [stale, fresh] = ['plugin.new-stale', 'plugin.new-fresh'].map((name) =>
    join(dirname(pluginCopyOf(root)), name)
  );
  put(join(stale ?? '', 'x'), '');
  put(join(fresh ?? '', 'x'), '');
  utimesSync(stale ?? '', new Date(0), new Date(0));
  await refresh(cached('1.0.0'));
  expect(beside()).toEqual(['plugin', 'plugin.json', 'plugin.new-fresh']);
});

test('a home running from the copy is brought up to date as Codex’s marketplace is', () => {
  const facts = {
    claudeDir: '/c',
    codexDir: '/x',
    upstream: 'a/b',
    hasGit: false,
    origin: null,
    copy: { dir: '/copy', marketplace: 'acme' }
  };
  expect(installOf({ ...facts, root: '/copy' })).toEqual({ kind: 'codex', marketplace: 'acme' });
  expect(installOf({ ...facts, root: '/other' })).toEqual({ kind: 'unknown' });
});

test('a version Codex fetched since waits for the upgrade, whichever folder the home runs from decides if it counts', async () => {
  const cache = join(codexDir(), 'plugins', 'cache');
  const waiting = (from = pluginCopyOf(root)) => fetchedSince(from, cache, root)?.version;
  const old = cached('1.9.0');
  expect(waiting(old), 'no copy yet').toBeUndefined();
  await refresh(old);
  expect(waiting(), 'the same version').toBeUndefined();
  cached('1.10.0');
  cached('1.9.1');
  cached('2.0.0', 'another');
  expect(waiting()).toBe('1.10.0');
  expect(waiting(join(root, 'clone')), 'a clone').toBeUndefined();
  await refresh(join(cache, 'acme', 'agentlayer', '1.10.0'));
  expect(waiting(), 'after the upgrade').toBeUndefined();
});
