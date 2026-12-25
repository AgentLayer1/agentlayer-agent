import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pluginName } from '../../../src/shared/naming';
import { statusLineSetting, titleSetting } from '../../../src/statusline/setting';
import { buildUserConfig, pathsUnder, rulePath, type UserConfigInputs } from './antigravity-user-config';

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
  pathsUnder: () => [],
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

  test('turn the feedback survey off and the detail up, unless the operator chose either', () => {
    expect(settings).toMatchObject({ showFeedbackSurvey: false, verbosity: 'high' });
    const chosen = buildUserConfig(inputs({ settings: { showFeedbackSurvey: true, verbosity: 'low' } })).settings;
    expect(chosen).not.toHaveProperty('showFeedbackSurvey');
    expect(chosen).not.toHaveProperty('verbosity');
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
      showFeedbackSurvey: false,
      verbosity: 'high',
      permissions: { allow, ask, deny },
      statusLine: statusLineSetting(join(CHECKOUT, 'src', 'cli.ts')),
      title: titleSetting(join(CHECKOUT, 'src', 'cli.ts'))
    };
    expect(buildUserConfig(inputs({ settings: current })).settings).toEqual({});
  });
});

test('blocks the files a wildcard deny matches today, in the home and the code, and lists a path no rule can name', () => {
  const files = [join(HOME, 'projects', 'acme.toml'), join(HOME, 'notes.md'), join(HOME, '[slug]', 'acme.toml')];
  const code = [join(CODE, 'acme.key'), join(CODE, 'acme.toml')];
  mkdirSync(join(HOME, '[slug]'), { recursive: true });
  symlinkSync(join(HOME, '[slug]'), join(HOME, 'linked'), 'junction');
  const { settings, heldByHook } = buildUserConfig(
    inputs({
      claudeUser: {},
      claudeHome: { permissions: { deny: ['Edit(/**/acme.toml)', 'Edit(/linked)', 'Read(/private/keys)', `Read(/${CODE}/*.key)`] } },
      pathsUnder: (root) => (root === HOME ? files : root === CODE ? code : [])
    })
  );
  const deny = settings.permissions?.deny ?? [];
  expect(deny).toContain(`write_file(${files[0]})`);
  expect(deny).toContain(`read_file(${join(HOME, 'private', 'keys')})`);
  expect(deny).toContain(`read_file(${code[0]})`);
  expect(deny).not.toContain(`write_file(${code[1]})`);
  expect(deny.some((rule) => rule.includes('notes.md') || rule.includes('[slug]'))).toBe(false);
  expect(heldByHook).toEqual([`${CODE}/*.key`, `${HOME}/**/acme.toml`, join(HOME, '[slug]')]);
});

test('a folder a wildcard deny matches is one rule for everything in it, however many files it holds', () => {
  const dist = Array.from({ length: 20_000 }, (_, index) => join(CODE, 'app', 'dist', `chunk-${index}.js`));
  const config = buildUserConfig(
    inputs({
      claudeUser: {},
      claudeHome: { permissions: { deny: ['Read(**/dist/**)', 'Edit(**/keys)'] } },
      pathsUnder: (root) => (root === CODE ? [join(CODE, 'app', 'dist'), ...dist, join(CODE, 'keys')] : [])
    })
  );
  const deny = config.settings.permissions?.deny ?? [];
  expect(deny.filter((rule) => rule.includes(join(CODE, 'app')))).toEqual([`read_file(${join(CODE, 'app', 'dist')})`]);
  expect(deny).toContain(`write_file(${join(CODE, 'keys')})`);
});

test('a wildcard deny blocks an empty folder and a folder the agent works in, and never what a link leads to', () => {
  const home = join(SCRATCH, 'Ada');
  const [root, empty, outside] = [join(SCRATCH, 'work', 'keys'), join(home, 'nested', 'keys'), join(SCRATCH, 'outside')];
  [root, empty, outside, join(home, '.claude')].forEach((folder) => mkdirSync(folder, { recursive: true }));
  symlinkSync(outside, join(home, 'keys'), 'junction');
  writeFileSync(
    join(home, '.claude', 'settings.json'),
    JSON.stringify({ permissions: { deny: ['Read(**/keys/**)'], additionalDirectories: [root] } })
  );
  const none = join(SCRATCH, 'none.json');
  const script = join(import.meta.dir, 'antigravity-user-config.ts');
  const args = ['--home', home, '--manifest', none, '--settings', none, '--claude-settings', none];
  const { stdout } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf-8' });
  const { deny } = JSON.parse(stdout).settings.permissions;
  expect(deny).toContain(`read_file(${root})`);
  expect(deny).toContain(`read_file(${empty})`);
  expect(deny.some((rule: string) => rule.includes(outside) || rule === `read_file(${join(home, 'keys')})`)).toBe(false);
});

test('a relative user-level deny holds from every folder the agent works in, one inside another included', () => {
  const files = [join(CODE, '.env'), join(CODE, 'acme', '.env'), join(CODE, 'other', '.env')];
  const { settings } = buildUserConfig(
    inputs({
      claudeUser: { permissions: { deny: ['Read(./.env)'] } },
      pathsUnder: (root) => (root === CODE ? [...files, join(CODE, 'acme'), join(CODE, 'other')] : [])
    })
  );
  const read = settings.permissions?.deny?.filter((rule) => rule.endsWith('/.env)'));
  expect(read).toEqual([files[0], files[1]].map((file) => `read_file(${file})`));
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
  const pathsUnder = (root: string): string[] => files[root] ?? [];
  const deniesOf = (overrides: Partial<UserConfigInputs>): string[] =>
    buildUserConfig(inputs({ pathsUnder, ...overrides })).settings.permissions?.deny ?? [];

  test('is denied file by file for what matches today, in the home and every folder the agent works in', () => {
    const deny = deniesOf({ claudeUser: { permissions: { deny: ['Read(**/.env)'] } } });
    [join(HOME, '.env'), join(CODE, 'acme', '.env')].forEach((file) => expect(deny).toContain(`read_file(${file})`));
    expect(deny).not.toContain(`read_file(${join(HOME, 'notes.md')})`);
  });

  test("a home's own bare wildcard covers its code folders too, and a rule of its own folder stays there", () => {
    const claudeHome = { permissions: { deny: ['Read(./private/**)', 'Read(./*.ts)', 'Read(**/*.pem)'] } };
    const deny = deniesOf({ claudeUser: {}, claudeHome });
    expect(deny).toContain(`read_file(${join(HOME, 'private')})`);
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

test("the scan sees the operator's own key files, never a package's or a cache's", () => {
  const root = join(SCRATCH, 'scan');
  const [own, installed, cached] = [
    ['app', 'server.pem'],
    ['app', '.venv', 'lib', 'site-packages', 'certifi', 'cacert.pem'],
    ['.cache', 'uv', 'archive', 'certifi', 'cacert.pem']
  ].map((parts) => join(root, ...parts));
  [own, installed, cached].forEach((path) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
  });
  expect(pathsUnder(root).filter((path) => path.endsWith('.pem'))).toEqual([own]);
  expect(pathsUnder(join(root, '.cache', 'uv'))).toEqual([]);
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
