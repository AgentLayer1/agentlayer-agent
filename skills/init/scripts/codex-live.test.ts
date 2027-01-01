import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pluginName } from '../../../src/shared/naming';
import { readBaseline } from './claude-baseline';
import { askCodex } from './codex-check';

/**
 * What no reading of Codex's docs can settle, asked of the installed Codex on a throwaway home and Codex folder. Off
 * unless asked for, since the suite never waits on a real host: after a Codex release, or a change to the profile, run
 * `CODEX_LIVE=1 bun test skills/init/scripts/codex-live.test.ts` from the checkout, in a terminal of your own.
 */
const LIVE = process.env.CODEX_LIVE === '1';
const { PATH } = process.env;
if (LIVE) {
  // The preload puts a stand-in codex first.
  process.env.PATH = PATH?.split(delimiter).slice(1).join(delimiter);
}
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-live-')));
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(ROOT, { recursive: true, force: true });
});
const [HOME, VAULT, CODEX_HOME] = ['home', 'vault', 'codex'].map((name) => join(ROOT, name)) as [string, string, string];
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const inCodex = (cwd: string, ...args: string[]) =>
  spawnSync('codex', ['sandbox', ...args], { cwd, encoding: 'utf-8', env: { ...process.env, CODEX_HOME } });

describe.skipIf(!LIVE)("the installed Codex, under a home's generated profile", () => {
  let written = '';
  const user = join(ROOT, 'user.json');
  /** Writes the home's settings and its Codex wiring from them; gives back what the setup complained of. */
  const wire = (network: object = {}): string => {
    const deny = [...readBaseline().deny, 'Read(./private/**)', `Read(/${VAULT}/**)`];
    const sandbox = { network: { allowedDomains: ['example.org'], ...network } };
    put(join(HOME, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny }, sandbox }));
    const setup = [join(import.meta.dir, 'codex-setup.ts'), '--home', HOME, '--write'];
    const theirs = ['--claude-user-settings', user, '--codex-user-config', join(ROOT, 'none.toml')];
    return spawnSync(process.execPath, [...setup, ...theirs], { encoding: 'utf-8' }).stderr;
  };
  beforeAll(() => {
    put(join(HOME, 'AGENTS.md'), 'manual');
    [join(HOME, 'private', 'x'), join(VAULT, 'key'), join(ROOT, 'mine', 'key')].forEach((path) => put(path, 'hidden'));
    put(user, JSON.stringify({ permissions: { deny: [`Read(/${ROOT}/mine/**)`, `Read(/${ROOT}/**)`, 'Read(**)'] } }));
    put(join(CODEX_HOME, 'config.toml'), `[projects.${JSON.stringify(HOME)}]\ntrust_level = "trusted"\n`);
    spawnSync('git', ['init', '-q', HOME]);
    written = wire();
  });
  const profiled = (...command: string[]) => inCodex(HOME, '-P', pluginName(), '--', ...command);

  test('Codex can start its sandbox here, or nothing below means anything', () => {
    expect(inCodex(ROOT, '--', 'echo', 'ok')).toMatchObject({ status: 0, stdout: 'ok\n' });
  });

  test('the config is accepted, and one Codex would refuse is caught', () => {
    expect(written).toBe('');
    const config = readFileSync(join(HOME, '.codex', 'config.toml'), 'utf-8');
    expect(askCodex(config, pluginName())).toEqual({ kind: 'accepted' });
    const broken = config.replace(/"(?:\*\*\/)?\*\.env" = "deny"/, '"./.env" = "deny"');
    expect(askCodex(broken, pluginName())).toEqual({ kind: 'refused', said: expect.stringContaining('./.env') });
  });

  test('the agent reads its manual, writes and commits', () => {
    expect(profiled('cat', 'AGENTS.md').stdout).toBe('manual');
    const commit = 'git add AGENTS.md && git -c user.name=Ada -c user.email=ada@acme.example commit -qm first && echo done';
    expect(profiled('sh', '-c', commit)).toMatchObject({ status: 0, stdout: 'done\n' });
  });

  test('the command proxy accepts a listed HTTPS destination and refuses an unlisted one', () => {
    const connect = (domain: string) =>
      profiled('curl', '-q', '-sSI', '--max-time', '10', '-o', '/dev/null', '-w', '%{http_connect}', `https://${domain}/`);
    const allowed = connect('example.org');
    expect(allowed.stdout, allowed.stderr).toBe('200');
    const blocked = connect('example.com');
    expect(blocked.stdout, blocked.stderr).toBe('403');
  }, 30_000);

  test("the home's blocks and the operator's hold, and its settings can't be written", () => {
    expect(profiled('cat', 'AGENTS.md').status, 'a read that is allowed works, so the rest fail for the right reason').toBe(0);
    [join(HOME, 'private', 'x'), join(VAULT, 'key'), join(ROOT, 'mine', 'key')].forEach((path) => {
      const read = profiled('cat', path);
      expect(read.status, path).not.toBe(0);
      expect(read.stdout).not.toContain('hidden');
    });
    expect(profiled('sh', '-c', 'echo x >> .claude/settings.json').status).not.toBe(0);
  });

  test('a command deletes and renames ordinary folders, in the home and the temp folder, while secrets stay shut', () => {
    const [build, temp] = [join(HOME, 'build'), join(ROOT, 'temp')];
    const tidy = (folder: string) =>
      profiled('sh', '-c', `mkdir -p "${folder}/a/b" && mv "${folder}/a" "${folder}/c" && rm -r "${folder}" && echo gone`);
    [build, temp].forEach((folder) => expect(tidy(folder), folder).toMatchObject({ status: 0, stdout: 'gone\n' }));
    const hidden = [
      join(HOME, '.state', 'secrets', 'token'),
      join(HOME, 'app', 'secrets', 'x'),
      join(HOME, 'app', '.env'),
      join(HOME, 'app', '.env.production'),
      join(HOME, 'app', 'certs', 'privkey.pem'),
      join(HOME, 'odd-name.pem')
    ];
    hidden.forEach((path) => {
      put(path, 'hidden');
      expect(profiled('cat', path).status, path).not.toBe(0);
    });
    const moved = `mv "${join(HOME, 'app')}" "${join(HOME, 'moved')}"; cat "${join(HOME, 'moved', 'secrets', 'x')}"`;
    expect(profiled('sh', '-c', moved).stdout, 'moving the folder above one opens nothing').not.toContain('hidden');
  }, 30_000);

  test("a local service is out of reach until the home opens them, and the site limit holds after", () => {
    const service = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => undefined } });
    const connect = () => profiled('nc', '-z', '-w', '3', '127.0.0.1', String(service.port));
    try {
      expect(connect().status).not.toBe(0);
      expect(wire({ allowLocalBinding: true })).toBe('');
      const opened = connect();
      expect(opened.status, opened.stderr).toBe(0);
      expect(profiled('curl', '-q', '-sSI', '--max-time', '10', 'https://example.com/').status).not.toBe(0);
    } finally {
      service.stop(true);
    }
  }, 30_000);
});
