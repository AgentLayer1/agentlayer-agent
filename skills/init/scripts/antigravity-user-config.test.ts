import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pluginName } from '../../../src/shared/naming';
import { statusLineSetting, titleSetting } from '../../../src/statusline/setting';
import { buildUserConfig, rulePath, type UserConfigInputs } from './antigravity-user-config';

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'antigravity-user-config-')));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));
const HOME = join(SCRATCH, 'Nova');
const CHECKOUT = join(SCRATCH, 'acme-plugin');
const CODE = join(SCRATCH, 'code');
const VAULT = join(SCRATCH, 'vault');
[HOME, CHECKOUT, join(CODE, 'acme'), VAULT].forEach((folder) => mkdirSync(folder, { recursive: true }));
symlinkSync(CHECKOUT, join(SCRATCH, 'linked-plugin'), 'junction');

const inputs = (overrides: Partial<UserConfigInputs> = {}): UserConfigInputs => ({
  home: HOME,
  checkout: CHECKOUT,
  manifest: {},
  settings: {},
  claudeUser: {
    permissions: {
      deny: [
        `Read(/${VAULT}/**)`,
        `Read(/${VAULT}/keys.txt)`,
        `Read(/${SCRATCH}/wallets/**/acme*/**)`,
        'Read(**/.env)',
        `Read(/${CODE}/**/token*)`,
        `Edit(/${SCRATCH}/profile.sh)`,
        `Edit(/${VAULT}/notes.txt)`,
        'Bash(sudo *)',
        'Bash(git push --force*)',
        'Bash(curl *|sh*)'
      ]
    },
    sandbox: { network: { allowedDomains: ['github.com', '*.npmjs.org'] } }
  },
  codeRoots: [CODE, join(CODE, 'acme')],
  claudeHome: { sandbox: { filesystem: { allowWrite: [join(SCRATCH, 'cache')] } } },
  filesUnder: () => [],
  ...overrides
});

describe('the plugins manifest', () => {
  test('missing, an entry to add, or current however the path to the checkout is spelled', () => {
    expect(buildUserConfig(inputs()).manifest).toBe('missing');
    expect(buildUserConfig(inputs({ manifest: { entries: [{ path: SCRATCH }] } })).manifest).toBe('add-entry');
    const linked = { entries: [{ path: join(SCRATCH, 'linked-plugin') }] };
    expect(buildUserConfig(inputs({ manifest: linked })).manifest).toBe('current');
  });
});

describe('the CLI settings', () => {
  const { settings, heldByHook } = buildUserConfig(inputs());
  const deny = settings.permissions?.deny ?? [];
  const allow = settings.permissions?.allow ?? [];
  const ask = settings.permissions?.ask ?? [];

  test('turn the sandbox on', () => {
    expect(settings.enableTerminalSandbox).toBe(true);
  });

  test("deny the home's secrets and each Claude deny as a resolved path, folder rules covering what they hold", () => {
    expect(deny).toContain(`read_file(${join(HOME, '.state', 'secrets')})`);
    expect(deny).toContain(`read_file(${VAULT})`);
    expect(deny).not.toContain(`read_file(${join(VAULT, 'keys.txt')})`);
    expect(deny).toContain(`read_file(${join(SCRATCH, 'wallets')})`);
    expect(deny).toContain(`write_file(${join(SCRATCH, 'profile.sh')})`);
    ['.agents', '.claude', '.codex', '.mcp.json'].forEach((name) =>
      expect(deny).toContain(`write_file(${join(HOME, name)})`)
    );
    expect(deny).not.toContain(`write_file(${join(VAULT, 'notes.txt')})`);
    expect(deny).toEqual(expect.arrayContaining(['command(sudo)', 'command(git push --force)']));
  });

  test('no path rule holds a glob; a wildcard over the work or everywhere stays with the hook', () => {
    const pathTargets = [...deny, ...allow].flatMap((rule) => /^(?:read|write)_file\((.*)\)$/.exec(rule)?.[1] ?? []);
    expect(pathTargets.length).toBeGreaterThan(5);
    expect(pathTargets.filter((target) => /[*?[\]{}]/.test(target))).toEqual([]);
    expect(heldByHook).toEqual(['**/.env', `${CODE}/**/token*`]);
  });

  test('allow the checkout read, the outermost folders the agent writes, and the domains', () => {
    expect(allow).toEqual([
      `read_file(${CHECKOUT})`,
      `write_file(${CODE})`,
      `write_file(${join(SCRATCH, 'cache')})`,
      'read_url(github.com)',
      'read_url(npmjs.org)'
    ]);
  });

  test('ask before the wiring writer, under either name Antigravity gives its server', () => {
    expect(ask).toEqual([`mcp(${pluginName()}_agent/wiring_write)`, `mcp(${basename(CHECKOUT)}_agent/wiring_write)`]);
  });

  test("add the agent's status line when there is none, refresh one naming another checkout, keep the operator's own", () => {
    const own = statusLineSetting(join(CHECKOUT, 'src', 'cli.ts'));
    expect(settings.statusLine).toEqual(own);
    const stale = { statusLine: statusLineSetting(join(SCRATCH, 'old-plugin', 'src', 'cli.ts')) };
    expect(buildUserConfig(inputs({ settings: stale })).settings.statusLine).toEqual(own);
    const theirs = { statusLine: { type: 'command', command: '~/.gemini/antigravity-cli/statusline.sh' } };
    expect(buildUserConfig(inputs({ settings: theirs })).settings.statusLine).toBeUndefined();
  });

  test("add the agent's window title the same way, keeping the operator's own", () => {
    const own = titleSetting(join(CHECKOUT, 'src', 'cli.ts'));
    expect(own.command).toEndWith(' statusline --title');
    expect(settings.title).toEqual(own);
    const stale = { title: titleSetting(join(SCRATCH, 'old-plugin', 'src', 'cli.ts')) };
    expect(buildUserConfig(inputs({ settings: stale })).settings.title).toEqual(own);
    const theirs = { title: { type: 'command', command: '~/.gemini/antigravity-cli/title.sh' } };
    expect(buildUserConfig(inputs({ settings: theirs })).settings.title).toBeUndefined();
  });

  test("list only what the user's file lacks", () => {
    const current = {
      enableTerminalSandbox: true,
      permissions: { allow, ask, deny },
      statusLine: statusLineSetting(join(CHECKOUT, 'src', 'cli.ts')),
      title: titleSetting(join(CHECKOUT, 'src', 'cli.ts'))
    };
    expect(buildUserConfig(inputs({ settings: current })).settings).toEqual({});
  });
});

test("a wildcard under the user's whole home is never widened to it", () => {
  const broad = inputs({ claudeUser: { permissions: { deny: ['Read(~/*.key)'] } } });
  const { settings, heldByHook } = buildUserConfig(broad);
  expect(settings.permissions?.deny?.some((rule) => rule === `read_file(${homedir()})`)).toBe(false);
  expect(heldByHook).toEqual([join(homedir(), '*.key')]);
});

describe('a wildcard deny over the work', () => {
  const WORK = join(SCRATCH, 'work');
  const files: Record<string, string[]> = {
    [HOME]: [join(HOME, '.env'), join(HOME, 'private', 'plan.md'), join(HOME, 'notes.md')],
    [CODE]: [join(CODE, 'acme', '.env'), join(CODE, 'acme', 'src', 'app.ts'), join(CODE, 'acme', 'src', 'id.pem')],
    [WORK]: [join(WORK, 'site', '.env')]
  };
  const filesUnder = (root: string): string[] => files[root] ?? [];
  const deniesOf = (overrides: Partial<UserConfigInputs>): string[] =>
    buildUserConfig(inputs({ filesUnder, ...overrides })).settings.permissions?.deny ?? [];

  test('is denied file by file for what matches today, in the home and every folder the agent works in', () => {
    const deny = deniesOf({ claudeUser: { permissions: { deny: ['Read(**/.env)'] } } });
    [join(HOME, '.env'), join(CODE, 'acme', '.env')].forEach((file) => expect(deny).toContain(`read_file(${file})`));
    expect(deny).not.toContain(`read_file(${join(HOME, 'notes.md')})`);
  });

  test("a home's own bare wildcard covers its code folders too, and a rule of its own folder stays there", () => {
    const claudeHome = { permissions: { deny: ['Read(./private/**)', 'Read(./*.ts)', 'Read(**/*.pem)'] } };
    const deny = deniesOf({ claudeUser: {}, claudeHome });
    expect(deny).toContain(`read_file(${join(HOME, 'private', 'plan.md')})`);
    expect(deny).toContain(`read_file(${join(CODE, 'acme', 'src', 'id.pem')})`);
    expect(deny).not.toContain(`read_file(${join(CODE, 'acme', 'src', 'app.ts')})`);
  });

  test('never widens to a folder the agent writes, however that folder is granted or spelled', () => {
    const viaAllowWrite = deniesOf({
      claudeUser: { permissions: { deny: [`Read(/${WORK}/**/.env)`] } },
      claudeHome: { sandbox: { filesystem: { allowWrite: [WORK] } } }
    });
    expect(viaAllowWrite).not.toContain(`read_file(${WORK})`);
    expect(viaAllowWrite).toContain(`read_file(${join(WORK, 'site', '.env')})`);
    const belowCodeRoot = deniesOf({ claudeUser: { permissions: { deny: [`Read(/${CODE}/acme/src/*.pem)`] } } });
    expect(belowCodeRoot).not.toContain(`read_file(${join(CODE, 'acme', 'src')})`);
    expect(belowCodeRoot).toContain(`read_file(${join(CODE, 'acme', 'src', 'id.pem')})`);
    const linked = deniesOf({
      claudeUser: { permissions: { deny: [`Read(/${join(SCRATCH, 'linked-plugin')}/**/.env)`] } }
    });
    expect(linked).not.toContain(`read_file(${CHECKOUT})`);
  });
});

test('on Windows a rule names its path as Antigravity checks it: no drive letter, forward slashes', () => {
  expect(rulePath('C:\\Users\\ada\\Nova\\.state\\secrets', true)).toBe('/Users/ada/Nova/.state/secrets');
  expect(rulePath('d:/acme/.env', true)).toBe('/acme/.env');
  expect(rulePath('/Users/ada/Nova/.env', false)).toBe('/Users/ada/Nova/.env');
});

test("a home's own path deny becomes a path rule, as a user-level one does", () => {
  const claudeHome = { permissions: { deny: [`Read(/${VAULT}/**)`, `Read(/${VAULT}/keys.txt)`] } };
  const deny = buildUserConfig(inputs({ claudeUser: {}, claudeHome })).settings.permissions?.deny ?? [];
  expect(deny).toContain(`read_file(${VAULT})`);
});

test("a home's denies are enough on their own: the same rules come out whether or not the user level repeats them", () => {
  const permissions = {
    deny: [
      `Read(/${VAULT}/**)`,
      'Read(**/.env)',
      `Edit(/${SCRATCH}/profile.sh)`,
      'Edit(//**/.acme/**)',
      'Edit(/**/x.toml)'
    ]
  };
  const alone = buildUserConfig(inputs({ claudeUser: {}, claudeHome: { permissions } }));
  expect(buildUserConfig(inputs({ claudeUser: { permissions }, claudeHome: { permissions } })).settings).toEqual(
    alone.settings
  );
  const deny = alone.settings.permissions?.deny ?? [];
  expect(deny).toContain(`read_file(${VAULT})`);
  expect(deny).toContain(`write_file(${join(SCRATCH, 'profile.sh')})`);
  expect(alone.heldByHook).toEqual(['**/.env', '/**/.acme/**', join(HOME, '**', 'x.toml')]);
});
