import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ALERT_NAMES } from '@/responsibilities/alerts';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { ALERT_ADAPTERS } from '@/workstations/registry';

// An adapter family is a folder with `adapters/` in it: `contract.ts` says what an adapter is, `registry.ts` lists them,
// and nothing else reaches an adapter but the registry, the adapters themselves and tests.
const SRC = resolve(PLUGIN_SOURCE_ROOT, 'src');
const IMPORT = /(?:from|import)\s*\(?\s*(['"])([^'"]+)\1/g;

const FAMILIES = [...new Bun.Glob('**/adapters/').scanSync({ cwd: SRC, onlyFiles: false })]
  .filter((path) => path.split('/').filter((part) => part === 'adapters').length === 1)
  .map((path) => dirname(path))
  .sort();

const SOURCES = [...new Bun.Glob('{src,skills}/**/*.ts').scanSync(PLUGIN_SOURCE_ROOT)]
  .filter((path) => !path.endsWith('.test.ts'))
  .sort();

// Each module a file imports, re-exports or loads, in either quote, as the source path it reaches: `@/` from src, a
// relative one from the file's folder.
const importsOf = (file: string): string[] => {
  const path = resolve(PLUGIN_SOURCE_ROOT, file);
  return [...readFileSync(path, 'utf-8').matchAll(IMPORT)].flatMap((match) => {
    const spec = match[2] ?? '';
    const target = spec.startsWith('@/') ? join(SRC, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(path), spec) : '';
    return target ? [relative(SRC, target)] : [];
  });
};

// Imports of a host adapter from outside the hosts family, made before its contract had a member for what they read (a
// host's data folder, plugin entries, launcher, transcript filters). The list only shrinks: route one through the
// registry and take it off; a new one fails.
const BEFORE_THE_CONTRACT: Readonly<Record<string, readonly string[]>> = {
  hosts: [
    'skills/init/scripts/antigravity-user-config.ts -> hosts/adapters/antigravity/host',
    'skills/init/scripts/codex-setup.ts -> hosts/adapters/codex/host',
    'skills/init/scripts/codex-user-config.ts -> hosts/adapters/codex/host',
    'skills/self-review/scripts/plugin-source.ts -> hosts/adapters/codex/host',
    'src/footprint/antigravity.ts -> hosts/adapters/antigravity/host',
    'src/footprint/codex.ts -> hosts/adapters/codex/host',
    'src/footprint/gather.ts -> hosts/adapters/codex/host',
    'src/footprint/machine.ts -> hosts/adapters/antigravity/host',
    'src/footprint/machine.ts -> hosts/adapters/claude/launcher',
    'src/hooks/context.ts -> hosts/adapters/claude/transcript',
    'src/hooks/session-start.ts -> hosts/adapters/claude/launcher',
    'src/hosts/plugin-roots.ts -> hosts/adapters/antigravity/host',
    'src/hosts/plugin-roots.ts -> hosts/adapters/codex/host',
    'src/hosts/sessions.ts -> hosts/adapters/codex/host',
    'src/hosts/transcripts.ts -> hosts/adapters/claude/transcript',
    'src/keystore/command.ts -> hosts/adapters/claude/launcher',
    'src/knowledge/compile.ts -> hosts/adapters/claude/transcript',
    'src/movein/scan.ts -> hosts/adapters/codex/host',
    'src/packs/probe.ts -> hosts/adapters/claude/launcher',
    'src/packs/registry.ts -> hosts/adapters/claude/launcher',
    'src/upgrade/install.ts -> hosts/adapters/codex/host',
    'src/upgrade/registration.ts -> hosts/adapters/antigravity/host',
    'src/upgrade/registration.ts -> hosts/adapters/codex/host'
  ]
};

test('the families are found', () => {
  expect(FAMILIES).toEqual(['helpdesk', 'hosts', 'keystore', 'video', 'workstations']);
});

test.each(FAMILIES)('%s has a contract and a registry', (family) => {
  expect(existsSync(join(SRC, family, 'contract.ts'))).toBe(true);
  expect(existsSync(join(SRC, family, 'registry.ts'))).toBe(true);
});

test.each(FAMILIES)("only %s's registry and its adapters import an adapter", (family) => {
  const adapters = `${family}/adapters/`;
  const allowed = (file: string): boolean => file === `src/${family}/registry.ts` || file.startsWith(`src/${adapters}`);
  const reaching = SOURCES.filter((file) => !allowed(file)).flatMap((file) =>
    [...new Set(importsOf(file).filter((target) => target.startsWith(adapters)))].map((target) => `${file} -> ${target}`)
  );
  expect(reaching).toEqual([...(BEFORE_THE_CONTRACT[family] ?? [])]);
});

test('every alert name a job may use has a workstation that sends it', () => {
  expect(ALERT_ADAPTERS.map((adapter) => adapter.name).toSorted()).toEqual([...ALERT_NAMES].toSorted());
});
