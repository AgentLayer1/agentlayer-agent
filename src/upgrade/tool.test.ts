import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';
import { installDeps } from '@/upgrade/deps';
import { installRoot, runMigration, tools } from '@/upgrade/tool';

const runUpgrade = (version: string) =>
  tools[0].handler({ version }) as Promise<Record<string, unknown>>;

const home = mkdtempSync(join(tmpdir(), 'run-upgrade-'));
const PRELOAD_HOME = process.env.AGENT_HOME;

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  if (PRELOAD_HOME === undefined) delete process.env.AGENT_HOME;
  else process.env.AGENT_HOME = PRELOAD_HOME;
});

describe('run_upgrade', () => {
  test('refuses anything but MAJOR.MINOR.PATCH, so a version cannot name a path', async () => {
    expect(await runUpgrade('../../etc/passwd')).toMatchObject({ ok: false, found: false });
  });

  test('a pruned or never-shipped script is reported as already applied, not as an error', async () => {
    expect(await runUpgrade('0.3.0')).toMatchObject({ ok: true, found: false });
  });

  test('runs a migration against this home and returns its report', async () => {
    mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
    writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
    const script = join(home, 'migration.ts');
    writeFileSync(
      script,
      [
        "console.log('a progress line the report ignores');",
        'console.log(JSON.stringify({',
        '  ok: true,',
        '  home: process.env.AGENT_HOME,',
        '  cwd: process.cwd()',
        '}));'
      ].join('\n')
    );
    process.env.AGENT_HOME = home;
    const result = await runMigration(script, '1.2.3');
    expect(result).toMatchObject({
      ok: true,
      found: true,
      version: '1.2.3',
      report: { ok: true, home }
    });
    expect(realpathSync((result.report as { cwd: string }).cwd)).toBe(realpathSync(home));
  });

  test('a migration that exits non-zero is a failed run', async () => {
    const script = join(home, 'failing.ts');
    writeFileSync(script, "console.error('nope'); process.exit(3);");
    process.env.AGENT_HOME = home;
    expect(await runMigration(script, '1.2.4')).toMatchObject({ ok: false, found: true, exitCode: 3 });
  });

  test('takes exactly one of a version, install, baseline and leftovers', async () => {
    const mixed = [
      {},
      { version: '1.2.3', install: true },
      { version: '1.2.3', baseline: true },
      { install: true, baseline: true },
      { baseline: true, leftovers: 'clear' }
    ];
    const answers = await Promise.all(mixed.map((args) => tools[0].handler(args)));
    answers.forEach((answer) => expect(answer).toMatchObject({ ok: false, message: expect.stringContaining('exactly one') }));
  });

  test("baseline writes what this home's settings lack", async () => {
    process.env.AGENT_HOME = home;
    expect(await tools[0].handler({ baseline: true })).toMatchObject({ ok: true, message: 'The baseline completed.' });
    const { permissions } = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8'));
    expect(permissions.deny).toContain('Read(~/.aws/**)');
  });

  test('only leftovers: clear deletes what earlier releases left, and it is what the list named', async () => {
    process.env.AGENT_HOME = home;
    const leftover = join(home, RUNTIME_DIR, 'work.json');
    writeFileSync(leftover, '{}');
    await tools[0].handler({ baseline: true });
    const found = { ok: true, retired: [join(RUNTIME_DIR, 'work.json')], backups: [] };
    expect(await tools[0].handler({ leftovers: 'list' })).toEqual(found);
    expect(existsSync(leftover)).toBe(true);
    expect(await tools[0].handler({ leftovers: 'clear' })).toEqual({ ...found, failed: [] });
    expect(existsSync(leftover)).toBe(false);
  });

  test('install needs a pluginRoot it accepts', async () => {
    expect(await tools[0].handler({ install: true })).toMatchObject({
      ok: false,
      exitCode: -1
    });
    expect(
      await tools[0].handler({ install: true, pluginRoot: tmpdir() })
    ).toMatchObject({ ok: false, exitCode: -1 });
  });

  describe('installRoot', () => {
    const cache = mkdtempSync(join(tmpdir(), 'run-upgrade-cache-'));
    const plugin = join(cache, 'acme-market', 'acme-agent');
    const versionDir = (version: string, withPackage = true) => {
      const dir = join(plugin, version);
      mkdirSync(dir, { recursive: true });
      if (withPackage) writeFileSync(join(dir, 'package.json'), '{}');
      return dir;
    };
    const running = versionDir('0.9.1');

    afterAll(() => rmSync(cache, { recursive: true, force: true }));

    test("accepts the server's own root", () => {
      expect(installRoot(running, running)).toBe(realpathSync(running));
    });

    test('accepts the newer version folder an update landed beside it', () => {
      const updated = versionDir('0.9.2');
      expect(installRoot(updated, running)).toBe(realpathSync(updated));
    });

    test('refuses a sibling version folder with no package.json', () => {
      expect(installRoot(versionDir('0.9.3', false), running)).toBeNull();
    });

    test('refuses a version folder of another plugin', () => {
      const other = join(cache, 'acme-market', 'other-agent', '0.9.2');
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, 'package.json'), '{}');
      expect(installRoot(other, running)).toBeNull();
    });

    test('refuses a sibling of a checkout that is not a version folder', () => {
      const checkout = join(cache, 'acme-agent');
      const neighbour = join(cache, '1.0.0');
      [checkout, neighbour].forEach((dir) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), '{}');
      });
      expect(installRoot(neighbour, checkout)).toBeNull();
    });

    test('refuses a path that does not exist', () => {
      expect(installRoot(join(plugin, '9.9.9'), running)).toBeNull();
    });
  });

  test('install reports a clean bun install as ok', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-upgrade-install-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.0.0' }));
    try {
      expect(await installDeps(dir)).toMatchObject({ ok: true, exitCode: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a cancelled install stops and says so, never reporting a pass', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-upgrade-install-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.0.0' }));
    const controller = new AbortController();
    controller.abort();
    try {
      expect(await installDeps(dir, controller.signal)).toMatchObject({
        ok: false,
        message: 'bun install was cancelled.'
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('install reports a failing bun install with its exit code and stderr', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-upgrade-install-'));
    writeFileSync(join(dir, 'package.json'), '{ not json');
    try {
      const result = await installDeps(dir);
      expect(result.ok).toBe(false);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).not.toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
