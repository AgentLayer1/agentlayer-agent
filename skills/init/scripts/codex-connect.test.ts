import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pluginName } from '../../../src/shared/naming';

const PLUGIN = resolve(import.meta.dir, '..', '..', '..');
const user = realpathSync(mkdtempSync(join(tmpdir(), 'codex-connect-')));
afterAll(() => rmSync(user, { recursive: true, force: true }));

test('a clone’s plugin, loaded from the copy Codex makes of it, is connected from the clone itself', () => {
  const codex = join(user, '.codex');
  const cached = join(codex, 'plugins', 'cache', 'dev', pluginName(), '9.9.9');
  const home = join(user, 'Agents', 'Nova');
  [cached, home].forEach((folder) => mkdirSync(folder, { recursive: true }));
  ['src', 'skills', 'templates', 'agents', '.claude-plugin', 'package.json', 'tsconfig.json', 'bunfig.toml'].forEach((name) =>
    cpSync(join(PLUGIN, name), join(cached, name), { recursive: true })
  );
  writeFileSync(
    join(codex, 'config.toml'),
    `[marketplaces.dev]\nsource_type = "local"\nsource = '${PLUGIN}'\n\n[plugins."${pluginName()}@dev"]\nenabled = true\n`
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-install', join(cached, 'skills', 'init', 'scripts', 'codex-connect.ts'), '--home', home],
    {
      encoding: 'utf-8',
      env: { ...process.env, HOME: user, USERPROFILE: user, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: join(user, '.claude') }
    }
  );
  expect(stderr).toBe('');
  expect(status).toBe(0);
  expect(stdout).toContain(`is connected to Codex, from ${PLUGIN}.`);
  const wiring = ['hooks.json', 'config.toml'].map((name) => readFileSync(join(home, '.codex', name), 'utf-8'));
  expect(wiring.every((text) => text.includes(PLUGIN) && !text.includes(cached))).toBe(true);
  expect(existsSync(join(home, '.claude', 'settings.json'))).toBe(true);
});
