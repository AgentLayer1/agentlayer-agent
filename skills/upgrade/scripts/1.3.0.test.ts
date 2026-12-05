import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dir, '1.2.10.ts');

const homes: string[] = [];
const makeHome = (files: Record<string, string>): string => {
  const home = mkdtempSync(join(tmpdir(), 'migrate-1210-'));
  homes.push(home);
  Object.entries(files).forEach(([rel, content]) => {
    mkdirSync(dirname(join(home, rel)), { recursive: true });
    writeFileSync(join(home, rel), content);
  });
  return home;
};

interface Report {
  ok: boolean;
  moved: string[];
  conflicts: string[];
}

const run = (home: string): Report => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_')));
  const result = spawnSync('bun', [SCRIPT], { env: { ...env, AGENT_HOME: home }, encoding: 'utf-8' });
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}');
};

const read = (home: string, rel: string): string => readFileSync(join(home, rel), 'utf-8');

afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })));

describe('1.2.10 migration', () => {
  test('moves every flow, its secrets included, and leaves the rest of scripts/', () => {
    const home = makeHome({
      'scripts/browser/acme-login/index.ts': 'export {};\n',
      'scripts/browser/acme-login/.env': 'ACME_PASSWORD=hunter2\n',
      'scripts/browser/acme-login/assets/id.png': 'png',
      'scripts/browser/hacker-news/.env': 'TOKEN=1\n',
      'scripts/report.ts': 'export {};\n'
    });
    const report = run(home);
    expect(report.ok).toBe(true);
    expect(report.moved).toHaveLength(4);
    expect(report.conflicts).toEqual([]);
    expect(read(home, 'extensions/flows/acme-login/index.ts')).toBe('export {};\n');
    expect(read(home, 'extensions/flows/acme-login/.env')).toBe('ACME_PASSWORD=hunter2\n');
    expect(read(home, 'extensions/flows/acme-login/assets/id.png')).toBe('png');
    expect(read(home, 'extensions/flows/hacker-news/.env')).toBe('TOKEN=1\n');
    expect(existsSync(join(home, 'scripts', 'browser'))).toBe(false);
    expect(read(home, 'scripts/report.ts')).toBe('export {};\n');
  });

  test('keeps a file whose target differs where it is, and drops one already moved', () => {
    const home = makeHome({
      'scripts/browser/acme-login/index.ts': 'old\n',
      'scripts/browser/acme-login/index.md': 'same\n',
      'extensions/flows/acme-login/index.ts': 'new\n',
      'extensions/flows/acme-login/index.md': 'same\n'
    });
    const report = run(home);
    expect(report.conflicts).toEqual([join('scripts', 'browser', 'acme-login', 'index.ts')]);
    expect(report.moved).toEqual([]);
    expect(read(home, 'scripts/browser/acme-login/index.ts')).toBe('old\n');
    expect(existsSync(join(home, 'scripts', 'browser', 'acme-login', 'index.md'))).toBe(false);
    expect(read(home, 'extensions/flows/acme-login/index.ts')).toBe('new\n');
  });

  test('a home without scripts/browser/ is left as it is, and a second run does nothing', () => {
    const home = makeHome({ 'scripts/browser/x/index.ts': 'x\n' });
    expect(run(home).moved).toHaveLength(1);
    const again = run(home);
    expect(again.ok).toBe(true);
    expect(again.moved).toEqual([]);
    expect(run(makeHome({ 'README.md': '# home\n' }))).toMatchObject({ ok: true, moved: [], conflicts: [] });
  });
});
