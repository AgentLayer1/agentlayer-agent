import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MCP_PREFIX } from '@/config';
import { type PackDef, PACKS } from '@/packs/registry';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';

const CONFIGURE_DIR = join(PLUGIN_SOURCE_ROOT, 'skills', 'configure-skills');
const CONFIGURE = readFileSync(join(CONFIGURE_DIR, 'SKILL.md'), 'utf-8');
const README = readFileSync(join(PLUGIN_SOURCE_ROOT, 'README.md'), 'utf-8');
const DESCRIPTION = /^description: (.*)$/m.exec(CONFIGURE)?.[1] ?? '';
const packs: PackDef[] = Object.values(PACKS);
const labels = packs.map((pack) => pack.label);

const playbookPath = (walk: string): string => join(CONFIGURE_DIR, 'references', 'playbooks', `${walk}.md`);
const playbook = (walk: string): string => readFileSync(playbookPath(walk), 'utf-8');
const REMOVE = /^## Remove$/m;

const sources = (dir: string): string[] =>
  readdirSync(join(PLUGIN_SOURCE_ROOT, dir), { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => readFileSync(join(PLUGIN_SOURCE_ROOT, dir, file), 'utf-8'));

describe('the pack registry and configure-skills', () => {
  test("every pack's walk is a configure-skills playbook", () => {
    expect(packs.filter((pack) => !existsSync(playbookPath(pack.walk))).map((pack) => pack.walk)).toEqual([]);
  });

  test('every playbook belongs to a pack', () => {
    const files = readdirSync(join(CONFIGURE_DIR, 'references', 'playbooks')).map((file) => file.replace(/\.md$/, ''));
    expect(files.filter((file) => !packs.some((pack) => pack.walk === file))).toEqual([]);
  });

  test('every grant and deny the registry checks for is named by its set-up steps (tools by their short name)', () => {
    const setUp = (walk: string): string => playbook(walk).split(REMOVE)[0] ?? '';
    const unwritten = packs.flatMap((pack) =>
      [...(pack.grants ?? []), ...(pack.denies ?? [])]
        .filter((entry) => !setUp(pack.walk).includes(entry.replace(MCP_PREFIX, '')))
        .map((entry) => `${pack.label}: ${entry}`)
    );
    expect(unwritten).toEqual([]);
  });

  test('a playbook has removal steps exactly when configure can take its pack out', () => {
    expect(
      packs.filter((pack) => pack.removable !== REMOVE.test(playbook(pack.walk))).map((pack) => pack.label)
    ).toEqual([]);
  });

  test("configure-skills' description names every pack, so asking for one by name finds it", () => {
    expect(labels.filter((label) => !DESCRIPTION.includes(label))).toEqual([]);
  });

  test("the README's packs line names every pack", () => {
    const line = README.split('\n').find((text) => text.includes('Opt-in [packs]')) ?? '';
    expect(labels.filter((label) => !line.includes(label))).toEqual([]);
  });

  test('every "configure-skills → <pack>" pointer in the code names a real pack', () => {
    const named = [...sources('src'), ...sources('mods')].flatMap((text) =>
      [...text.matchAll(/configure-skills → (?:the )?([A-Z][A-Za-z]+(?: Store)?)/g)].map((match) => match[1] ?? '')
    );
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter((name) => !labels.includes(name))).toEqual([]);
  });

  test("the setup guides' --packs and -Packs take only real pack ids", () => {
    const ids = ['install/lib/core.sh', 'install/windows/run.ps1'].flatMap((file) =>
      (/\^\(none\|\(([a-z|]+)\)/.exec(readFileSync(join(PLUGIN_SOURCE_ROOT, file), 'utf-8'))?.[1] ?? '').split('|')
    );
    expect(ids).toEqual(['media', 'search', 'media', 'search']);
    expect(ids.filter((id) => !(id in PACKS))).toEqual([]);
  });
});
