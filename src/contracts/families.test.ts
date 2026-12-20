import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';

// An adapter family is a folder with `adapters/` in it: `contract.ts` says what an adapter is, `registry.ts` lists them,
// and nothing else reaches an adapter but the registry, the adapters themselves and tests.
const SRC = resolve(PLUGIN_SOURCE_ROOT, 'src');

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : []
  );

const familiesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) {
      return [];
    }
    const path = join(dir, entry.name);
    return [...(existsSync(join(path, 'adapters')) ? [path] : []), ...familiesUnder(path)].filter((found) => !found.includes(`${sep}adapters${sep}`));
  });

const FAMILIES = familiesUnder(SRC);

// Files that reached a host adapter directly before the hosts contract had a member for what they read (a host's data
// folder, plugin entries, launcher, transcript filters). The list only shrinks: route one through the registry and take
// it off; a new direct import fails.
const BEFORE_THE_CONTRACT: Readonly<Record<string, readonly string[]>> = {
  hosts: [
    'skills/init/scripts/antigravity-user-config.ts',
    'skills/init/scripts/codex-setup.ts',
    'skills/init/scripts/codex-user-config.ts',
    'skills/self-review/scripts/plugin-source.ts',
    'src/footprint/antigravity.ts',
    'src/footprint/codex.ts',
    'src/footprint/gather.ts',
    'src/footprint/machine.ts',
    'src/home/tool.ts',
    'src/hooks/context.ts',
    'src/hooks/session-start.ts',
    'src/hosts/plugin-roots.ts',
    'src/hosts/sessions.ts',
    'src/hosts/transcripts.ts',
    'src/keystore/cli.ts',
    'src/knowledge/compile.ts',
    'src/movein/scan.ts',
    'src/packs/probe.ts',
    'src/packs/registry.ts',
    'src/status/collect.ts',
    'src/upgrade/install.ts',
    'src/upgrade/registration.ts'
  ]
};
const SOURCES = [...filesUnder(SRC), ...filesUnder(resolve(PLUGIN_SOURCE_ROOT, 'skills'))].filter((path) => !path.endsWith('.test.ts'));

// Where each import of a file points, resolved: `@/` from src, a relative one from the file's folder.
const importsOf = (file: string): string[] =>
  [...readFileSync(file, 'utf-8').matchAll(/from '([^']+)'|import\('([^']+)'\)/g)].flatMap((match) => {
    const spec = match[1] ?? match[2] ?? '';
    if (spec.startsWith('@/')) {
      return [join(SRC, spec.slice(2))];
    }
    return spec.startsWith('.') ? [resolve(dirname(file), spec)] : [];
  });

test('the families are found', () => {
  expect(FAMILIES.map((family) => relative(SRC, family)).sort()).toEqual(['helpdesk', 'hosts', 'keystore', 'workstations']);
});

test.each(FAMILIES.map((family) => [relative(SRC, family), family]))('%s has a contract and a registry', (_name, family) => {
  expect(existsSync(join(family, 'contract.ts'))).toBe(true);
  expect(existsSync(join(family, 'registry.ts'))).toBe(true);
});

test.each(FAMILIES.map((family) => [relative(SRC, family), family]))(
  "only %s's registry and its adapters import an adapter",
  (name, family) => {
    const adapters = join(family, 'adapters') + sep;
    const allowed = (file: string): boolean => file === join(family, 'registry.ts') || file.startsWith(adapters);
    const reaching = SOURCES.filter((file) => !allowed(file) && importsOf(file).some((target) => target.startsWith(adapters)));
    expect(reaching.map((file) => relative(PLUGIN_SOURCE_ROOT, file)).sort()).toEqual([...(BEFORE_THE_CONTRACT[name] ?? [])]);
  }
);
