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
import {
  codexMarketplaceOf,
  copiedFrom,
  copyFetched,
  fetchedSince,
  lacksCopy,
  pluginCopyOf,
  refreshPluginCopy,
  wiringRoot
} from './plugin-copy';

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
  ['chromium-1', 'chromium_headless_shell-1'].forEach((name) =>
    put(join(dir, 'node_modules', 'playwright-core', '.local-browsers', name, 'INSTALLATION_COMPLETE'), '')
  );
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
  expect(readdirSync(join(pluginCopyOf(root), 'node_modules')).toSorted()).toEqual(['ours.js', 'playwright-core']);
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
  expect(beside()).toEqual(['plugin']);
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
  expect(beside()).toEqual(['plugin']);
});

test('copies from nowhere else: another marketplace, a clone, another plugin, or a folder outside Codex', async () => {
  await refresh(cached('1.0.0'));
  expect((await refresh(cached('9.0.0', 'other'))).message).toContain('comes from acme');
  put(join(codexDir(), 'config.toml'), '[marketplaces.acme]\nsource_type = "local"\nsource = "/code/plugin"\n\n[plugins."agentlayer@acme"]\nenabled = true\n');
  expect((await refresh(cached('2.0.0'))).message).toContain('your own clone at /code/plugin');
  put(join(root, 'elsewhere', '.claude-plugin', 'plugin.json'), '{"name":"agentlayer","version":"9.0.0"}');
  expect((await refresh(join(root, 'elsewhere'))).ok).toBe(false);
  expect(
    codexMarketplaceOf(join(codexDir(), 'plugins', 'cache', 'acme', 'another', '1.0.0'), codexDir())
  ).toBeUndefined();
  expect(code()).toBe('// 1.0.0');
});

test('never goes back a version, whoever finishes last', async () => {
  const [older, newer] = [cached('1.9.0'), cached('1.10.0')];
  const late = await refresh(older, {
    install: async (dir) => {
      await refresh(newer);
      return install(dir);
    }
  });
  expect(late).toMatchObject({ ok: true, changed: false, version: '1.10.0' });
  expect(await refresh(older)).toMatchObject({ ok: true, changed: false, version: '1.10.0' });
  expect(code()).toBe('// 1.10.0');
  expect(beside()).toEqual(['plugin']);
});

test('follows the operator to another marketplace only when told to, whatever version it has', async () => {
  await refresh(cached('2.0.0'));
  const other = cached('1.0.0', 'other');
  expect((await refresh(other)).ok).toBe(false);
  expect(await refresh(other, { isSwitch: true })).toMatchObject({ ok: true, changed: true, version: '1.0.0' });
  expect([code(), copiedFrom(root)]).toEqual(['// 1.0.0', 'other']);
  rmSync(join(pluginCopyOf(root), '.codex-marketplace.json'));
  expect(await refresh(cached('0.9.0', 'other')), 'nor when it no longer says where it came from').toMatchObject({
    ok: false,
    version: '1.0.0'
  });
});

test('a slow refresh never undoes a switch made while it ran', async () => {
  await refresh(cached('1.0.0'));
  const late = await refresh(cached('1.1.0'), {
    install: async (dir) => {
      await refresh(cached('1.0.0', 'other'), { isSwitch: true });
      return install(dir);
    }
  });
  expect(late).toMatchObject({ ok: false, changed: false });
  expect(late.message).toContain('comes from other');
  expect([code(), copiedFrom(root)]).toEqual(['// 1.0.0', 'other']);
});

test('packages that went missing come back where the copy is, whatever version Codex has', async () => {
  await refresh(cached('1.1.0'));
  const marker = join(pluginCopyOf(root), 'node_modules', 'playwright-core', '.local-browsers', 'chromium-1');
  rmSync(marker, { recursive: true });
  const broken = await refresh(cached('1.0.0'), { install: async () => ({ ok: false, message: 'No network.', stderr: '' }) });
  expect(broken).toMatchObject({ ok: false, version: '1.1.0', message: expect.stringContaining('No network.') });
  expect(await refresh(cached('1.0.0'))).toMatchObject({ ok: true, changed: false, version: '1.1.0' });
  expect(existsSync(marker)).toBe(true);
  expect(code()).toBe('// 1.1.0');
});

const registered = (...marketplaces: [name: string, type: 'git' | 'local'][]): void =>
  put(
    join(codexDir(), 'config.toml'),
    marketplaces
      .map(
        ([name, type]) =>
          `[marketplaces.${name}]\nsource_type = "${type}"\nsource = "/from/${name}"\n\n[plugins."agentlayer@${name}"]\nenabled = true\n`
      )
      .join('\n')
  );

test('the wiring names the copy from the day there is one, unless Codex runs a clone', async () => {
  const [own, copy] = [join(root, 'claude', '1.0.0'), pluginCopyOf(root)];
  const named = () => wiringRoot(own, codexDir(), root);
  registered(['acme', 'git']);
  expect(named(), 'no copy yet').toBe(own);
  await refresh(cached('1.0.0'));
  expect(named()).toBe(copy);
  registered(['other', 'git']);
  expect(named(), 'another marketplace, until the operator moves the copy').toBe(copy);
  registered(['acme', 'git'], ['dev', 'local']);
  expect(named(), 'a clone beside it, whoever asks').toBe('/from/dev');
  put(join(codexDir(), 'config.toml'), '');
  expect(named(), 'Codex can’t say').toBe(copy);
});

test('the newest version Codex fetched becomes the copy, and never under the session that runs it', async () => {
  const own = join(root, 'claude', '1.0.0');
  const fetch = (from = own) => copyFetched(from, { codexDir: codexDir(), userHome: root, install });
  registered(['acme', 'git']);
  expect(await fetch(), 'nothing fetched').toBeNull();
  put(join(own, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'agentlayer', version: '1.10.0' }));
  cached('1.9.0');
  const behind = await fetch();
  expect(behind, 'Codex hasn’t fetched what is upgrading').toMatchObject({ ok: false, changed: false });
  expect(behind?.message).toContain('codex plugin add agentlayer@acme');
  cached('1.10.0');
  expect(await fetch()).toMatchObject({ ok: true, changed: true, version: '1.10.0' });
  cached('1.11.0');
  expect(await fetch(pluginCopyOf(root))).toBeNull();
  expect(code()).toBe('// 1.10.0');
  registered(['dev', 'local']);
  expect(await fetch(), 'a clone').toBeNull();
});

test('a home waits for its copy only while Codex fetches the plugin and there is none', async () => {
  const lacks = () => lacksCopy(codexDir(), root);
  expect(lacks(), 'not in Codex').toBe(false);
  registered(['acme', 'git']);
  expect(lacks()).toBe(true);
  registered(['dev', 'local']);
  expect(lacks(), 'a clone').toBe(false);
  registered(['acme', 'git']);
  await refresh(cached('1.0.0'));
  expect(lacks()).toBe(false);
});

test('clears what a run that was cut off left, and not one that may still be going', async () => {
  const [stale, fresh] = ['plugin.new-stale', 'plugin.new-fresh'].map((name) =>
    join(dirname(pluginCopyOf(root)), name)
  );
  put(join(stale ?? '', 'x'), '');
  put(join(fresh ?? '', 'x'), '');
  utimesSync(stale ?? '', new Date(0), new Date(0));
  await refresh(cached('1.0.0'));
  expect(beside()).toEqual(['plugin', 'plugin.new-fresh']);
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
  const waiting = (from = pluginCopyOf(root)) => fetchedSince(from, codexDir(), root)?.version;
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
