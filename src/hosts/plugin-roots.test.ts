import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pluginName } from '@/shared/naming';
import { otherPluginRoots } from './plugin-roots';

const codexHome = (): string => process.env.CODEX_HOME ?? '';
const made: string[] = [];
afterEach(() => {
  made.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }));
  rmSync(join(codexHome(), 'config.toml'), { force: true });
  rmSync(join(codexHome(), 'plugins'), { recursive: true, force: true });
});

const write = (path: string, text: string): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};

test("Codex's enabled plugins come from its config and plugin cache on disk, this plugin and disabled ones left out", async () => {
  const marketplace = realpathSync(mkdtempSync(join(tmpdir(), 'codex-marketplace-')));
  made.push(marketplace);
  write(
    join(marketplace, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'acme-local',
      plugins: [{ name: 'acme-team', source: { source: 'local', path: './team' } }]
    })
  );
  mkdirSync(join(marketplace, 'team'), { recursive: true });
  const cachedIn = join(codexHome(), 'plugins', 'cache', 'acme-remote', 'acme-tools');
  ['1.9.0', '1.10.0'].forEach((version) => mkdirSync(join(cachedIn, version), { recursive: true }));
  const cached = realpathSync(cachedIn);
  write(
    join(codexHome(), 'config.toml'),
    [
      '[marketplaces.acme-local]',
      'source_type = "local"',
      `source = "${marketplace}"`,
      '',
      '[plugins."acme-team@acme-local"]',
      'enabled = true',
      '',
      '[plugins."acme-tools@acme-remote"]',
      'enabled = true',
      '',
      '[plugins."acme-old@acme-remote"]',
      'enabled = false',
      '',
      `[plugins."${pluginName()}@acme-local"]`,
      'enabled = true',
      ''
    ].join('\n')
  );
  const roots = await otherPluginRoots();
  expect(roots).toContain(join(marketplace, 'team'));
  expect(roots, 'the newest cached version, compared as numbers').toContain(join(cached, '1.10.0'));
  expect(roots.some((root) => root.includes('acme-old'))).toBe(false);
  expect(roots.some((root) => root === marketplace)).toBe(false);
}, 30_000);
