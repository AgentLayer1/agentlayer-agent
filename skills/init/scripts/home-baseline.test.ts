import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentSlug, pluginName } from '../../../src/shared/naming';
import { fencedJsonAfter } from './fenced-json';

const PLUGIN_NAME = pluginName();
const AGENT_SLUG = agentSlug();

const SCRIPT = resolve(import.meta.dir, 'home-baseline.ts');
const HAIKU = 'ANTHROPIC_DEFAULT_HAIKU_MODEL';
const TRAFFIC_KILL = 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC';
const TEMPLATE = readFileSync(resolve(import.meta.dir, '..', '..', '..', 'templates', '.gitignore'), 'utf-8');
const MISSING_GRANTS = [
  `Skill(${PLUGIN_NAME}:dashboard)`,
  `Skill(${PLUGIN_NAME}:attention)`,
  `Skill(${PLUGIN_NAME}:humanizer)`,
  `Skill(${PLUGIN_NAME}:setup-worktree)`,
  `Skill(${PLUGIN_NAME}:plan-spec)`,
  `mcp__plugin_${PLUGIN_NAME}_${AGENT_SLUG}__setup_worktree`
];

const dirs: string[] = [];
const scratchHome = (files: { gitignore?: string; settings?: object; local?: object } = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'home-baseline-'));
  dirs.push(dir);
  spawnSync('git', ['init', '-q', dir]);
  if (files.gitignore !== undefined) {
    writeFileSync(join(dir, '.gitignore'), files.gitignore);
  }
  if (files.settings || files.local) {
    mkdirSync(join(dir, '.claude'));
  }
  if (files.settings) {
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify(files.settings));
  }
  if (files.local) {
    writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify(files.local));
  }
  return dir;
};
const claudeDirWith = (settings: object = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'home-baseline-claude-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
  return dir;
};
const run = (home: string, extra: string[] = [], reports?: string) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'AGENT_REPORTS'));
  const claudeDir = extra.includes('--claude-dir') ? [] : ['--claude-dir', claudeDirWith()];
  const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, ...claudeDir, ...extra], {
    encoding: 'utf-8',
    env: reports ? { ...env, AGENT_REPORTS: reports } : env
  });
  expect(proc.stderr).toBe('');
  return JSON.parse(proc.stdout);
};
const gitignoreOf = (home: string): string => readFileSync(join(home, '.gitignore'), 'utf-8');
const ignored = (home: string, path: string): boolean =>
  spawnSync('git', ['-C', home, '-c', 'core.excludesFile=/dev/null', 'check-ignore', '-q', path]).status === 0;
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('home-baseline gitignore', () => {
  test('rewrites a bare .state/ so the compile cursor and baseline become trackable', () => {
    const home = scratchHome({ gitignore: 'node_modules/\n.state/\n' });
    const report = run(home, ['--write']);
    expect(report.gitignore.rewritten).toEqual(['.state/']);
    expect(report.gitignore.added).toContain('!.state/knowledge.json');
    expect(report.gitignore.added).toContain('reports/captures/');
    expect(gitignoreOf(home).startsWith('node_modules/\n.state/*\n')).toBe(true);
    expect(ignored(home, '.state/knowledge.json')).toBe(false);
    expect(ignored(home, '.state/version.json')).toBe(false);
    expect(ignored(home, '.state/secrets/.env')).toBe(true);
    expect(ignored(home, '.state/logs/server.log')).toBe(true);
    expect(ignored(home, 'reports/captures/shot.png')).toBe(true);
  });

  test('rewrites the anchored and slashless bare forms too', () => {
    const home = scratchHome({ gitignore: '/.state\n' });
    expect(run(home, ['--write']).gitignore.rewritten).toEqual(['/.state']);
    expect(ignored(home, '.state/knowledge.json')).toBe(false);
    expect(ignored(home, '.state/secrets/.env')).toBe(true);
  });

  test('adds the missing cursor negation to a home that only un-ignores version.json', () => {
    const operator = '# mine\nbuild/\n.state/*\n!.state/version.json\n';
    const home = scratchHome({ gitignore: operator });
    const report = run(home, ['--write']);
    expect(report.gitignore.rewritten).toEqual([]);
    expect(report.gitignore.added).toContain('!.state/knowledge.json');
    expect(report.gitignore.added).not.toContain('.state/*');
    expect(report.gitignore.added).not.toContain('!.state/version.json');
    expect(gitignoreOf(home).startsWith(operator)).toBe(true);
    expect(ignored(home, '.state/knowledge.json')).toBe(false);
    expect(ignored(home, '.state/secrets/.env')).toBe(true);
    expect(ignored(home, 'build/out.js')).toBe(true);
  });

  test('re-adds a negation the operator placed above the rule it carves out of', () => {
    const operator = '!.state/knowledge.json\n.state/*\n!.state/version.json\n';
    const home = scratchHome({ gitignore: operator });
    expect(ignored(home, '.state/knowledge.json')).toBe(true);
    expect(run(home, ['--write']).gitignore.added).toContain('!.state/knowledge.json');
    expect(gitignoreOf(home).startsWith(operator)).toBe(true);
    expect(ignored(home, '.state/knowledge.json')).toBe(false);
  });

  test('appends an anchor before its negation when the home has neither', () => {
    const home = scratchHome({ gitignore: '.DS_Store' });
    const { added } = run(home, ['--write']).gitignore;
    expect(added.indexOf('.state/*')).toBeLessThan(added.indexOf('!.state/knowledge.json'));
    expect(gitignoreOf(home).startsWith(`.DS_Store\n\n# ${PLUGIN_NAME}\n`)).toBe(true);
    expect(ignored(home, '.state/knowledge.json')).toBe(false);
    expect(ignored(home, '.state/secrets/.env')).toBe(true);
  });

  test('tracks the watermarks and the ledger, but not its locks or the caches, in a home on the old rules', () => {
    const home = scratchHome({ gitignore: '.state/*\n!.state/knowledge.json\n!.state/version.json\n' });
    const { added } = run(home, ['--write']).gitignore;
    expect(added.filter((rule: string) => rule.includes('.state'))).toEqual([
      '!.state/cadence.json',
      '!.state/review.json',
      '!.state/ledger/',
      '.state/ledger/*.lock',
      '.state/ledger/*.tmp'
    ]);
    expect(ignored(home, '.state/cadence.json')).toBe(false);
    expect(ignored(home, '.state/review.json')).toBe(false);
    expect(ignored(home, '.state/ledger/proposals.json')).toBe(false);
    expect(ignored(home, '.state/ledger/proposals.json.lock')).toBe(true);
    expect(ignored(home, '.state/ledger/jobs.json.123.0f1e.tmp'), "a dead write's temp file").toBe(true);
    expect(ignored(home, '.state/cache/lint.md')).toBe(true);
    expect(ignored(home, '.state/live/sync.lock')).toBe(true);
    expect(ignored(home, '.state/secrets/.env')).toBe(true);
  });

  test('keeps CRLF line endings', () => {
    const home = scratchHome({ gitignore: 'build/\r\n.state/\r\n' });
    run(home, ['--write']);
    expect(gitignoreOf(home).replaceAll('\r\n', '')).not.toContain('\n');
  });

  test('copies the template when the home has no .gitignore', () => {
    const home = scratchHome();
    expect(run(home, ['--write']).gitignore.created).toBe(true);
    expect(gitignoreOf(home)).toBe(TEMPLATE);
  });

  test('a second run changes nothing', () => {
    const home = scratchHome({ gitignore: '.state/\n' });
    run(home, ['--write']);
    const after = gitignoreOf(home);
    expect(run(home, ['--write']).gitignore).toEqual({ created: false, added: [], rewritten: [] });
    expect(gitignoreOf(home)).toBe(after);
    expect(run(scratchHome({ gitignore: TEMPLATE })).gitignore.added).toEqual([]);
  });

  test('reports without --write and leaves the file alone', () => {
    const home = scratchHome({ gitignore: '.state/\n' });
    expect(run(home).gitignore.rewritten).toEqual(['.state/']);
    expect(gitignoreOf(home)).toBe('.state/\n');
  });
});

describe('home-baseline settings', () => {
  const settingsOf = (files: { settings?: object; local?: object } = {}, extra: string[] = []) =>
    run(scratchHome(files), extra).settings;
  const fresh = settingsOf();
  const freshLists = fresh.fill.permissions;
  const baselineAllowMinus = (drop: string[]): string[] =>
    freshLists.allow.filter((entry: string) => !drop.includes(entry));

  test('reports the baseline grants a home is missing, and keeps remove_worktree out', () => {
    expect(freshLists.allow).toEqual(expect.arrayContaining(MISSING_GRANTS));
    expect(freshLists.allow).not.toContain(`mcp__plugin_${PLUGIN_NAME}_${AGENT_SLUG}__remove_worktree`);
    const { permissions } = settingsOf({
      settings: {
        permissions: { allow: [...baselineAllowMinus(MISSING_GRANTS), 'Bash(make *)'], ask: freshLists.ask }
      }
    }).fill;
    expect(permissions.allow.sort()).toEqual([...MISSING_GRANTS].sort());
    expect(permissions.ask).toBeUndefined();
  });

  test('never re-grants an entry the operator moved to ask or deny', () => {
    const { allow } = settingsOf({
      settings: {
        permissions: {
          allow: baselineAllowMinus(MISSING_GRANTS),
          ask: [`Skill(${PLUGIN_NAME}:plan-spec)`],
          deny: [`Skill(${PLUGIN_NAME}:humanizer)`]
        }
      }
    }).fill.permissions;
    expect(allow).not.toContain(`Skill(${PLUGIN_NAME}:plan-spec)`);
    expect(allow).not.toContain(`Skill(${PLUGIN_NAME}:humanizer)`);
    expect(allow).toContain(`Skill(${PLUGIN_NAME}:attention)`);
  });

  test('backfills an ask guard even when the entry sits in allow, never when it sits in deny', () => {
    expect(freshLists.ask).toContain('Bash(git push)');
    const { ask } = settingsOf({
      settings: { permissions: { allow: ['Bash(git push)'], deny: ['Bash(gh pr merge *)'] } }
    }).fill.permissions;
    expect(ask).toContain('Bash(git push)');
    expect(ask).not.toContain('Bash(gh pr merge *)');
  });

  test('backfills the whole deny list, but for an entry the operator placed in any list', () => {
    expect(freshLists.deny).toEqual(
      expect.arrayContaining([
        'Bash(sudo *)',
        'Read(~/.aws/**)',
        'Bash(pip install*)',
        'Read(//**/.state/secrets/**)',
        'Edit(/**/bunfig.toml)'
      ])
    );
    const { deny } = settingsOf({
      settings: { permissions: { allow: ['Read(~/.npmrc)'], ask: ['Bash(sudo *)'], deny: ['Read(~/.aws/**)'] } }
    }).fill.permissions;
    ['Read(~/.npmrc)', 'Bash(sudo *)', 'Read(~/.aws/**)'].forEach((entry) => expect(deny).not.toContain(entry));
    expect(deny).toContain('Read(~/.gnupg/**)');
  });

  test('the user settings never stand in for the home: whatever they hold, the same gap is reported', () => {
    const everything = { ...fresh.fill, sandbox: { enabled: true }, idleCompaction: true };
    const covered = settingsOf({}, ['--claude-dir', claudeDirWith(everything)]);
    expect(covered.fill).toEqual(fresh.fill);
    expect(covered.newDenies).toEqual([]);
    const broken = claudeDirWith();
    writeFileSync(join(broken, 'settings.json'), '{ not json');
    expect(settingsOf({}, ['--claude-dir', broken]).fill).toEqual(fresh.fill);
  });

  test.skipIf(process.platform === 'win32')('fills the sandbox by what the home decided about it', () => {
    const undecided = settingsOf({ settings: { sandbox: { network: { allowedDomains: ['github.com'] } } } });
    expect(undecided.fill.sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false });
    // Anywhere else a sandbox that isn't set up would keep Claude Code from opening in the home.
    expect(undecided.fill.sandbox.failIfUnavailable).toBe(process.platform === 'darwin' ? true : undefined);
    expect(undecided.fill.sandbox.network.allowedDomains).toContain('registry.npmjs.org');
    expect(undecided.fill.sandbox.network.allowedDomains).not.toContain('github.com');

    const own = { enabled: true, network: { allowedDomains: ['acme.example'] } };
    expect(settingsOf({ settings: { sandbox: own } }).fill.sandbox).toEqual({
      filesystem: { denyRead: ['.state/secrets'], allowWrite: ['~/.cache/uv'] },
      credentials: { files: [{ path: '.state/secrets', mode: 'deny' }] },
      network: { allowedDomains: ['pypi.org', 'files.pythonhosted.org'] }
    });
    expect(fresh.fill.sandbox.credentials.files).toHaveLength(1);

    const off = settingsOf({ local: { sandbox: { enabled: false } } }).fill.sandbox;
    expect(Object.keys(off).sort()).toEqual(['credentials', 'filesystem', 'network']);
  });

  test('plansDirectory follows the reports root inside the home, and is never set to a folder outside it', () => {
    expect(fresh.fill.plansDirectory).toBe('./reports/plans');
    const inside = scratchHome();
    expect(run(inside, [], join(inside, 'out', 'reports')).settings.fill.plansDirectory).toBe('./out/reports/plans');
    const outside = run(scratchHome(), [], join(tmpdir(), 'elsewhere', 'reports'));
    expect(outside.settings.fill.plansDirectory).toBeUndefined();
  });

  test("a value either home file sets is the operator's, whatever it is", () => {
    expect(fresh.fill).toMatchObject({ effortLevel: 'high', cleanupPeriodDays: 99999, enableArtifact: false });
    expect(fresh.fill).not.toHaveProperty('model');
    const { fill } = settingsOf({
      settings: { idleCompaction: true, cleanupPeriodDays: 30, env: { DISABLE_TELEMETRY: '0' } },
      local: { enableArtifact: true, plansDirectory: './.claude/plans', permissions: { allow: MISSING_GRANTS } }
    });
    ['idleCompaction', 'cleanupPeriodDays', 'enableArtifact', 'plansDirectory'].forEach((key) =>
      expect(fill).not.toHaveProperty(key)
    );
    expect(fill.env).not.toHaveProperty('DISABLE_TELEMETRY');
    expect(fill.env).toHaveProperty('DISABLE_ERROR_REPORTING', '1');
    MISSING_GRANTS.forEach((grant) => expect(fill.permissions.allow).not.toContain(grant));
  });

  test('gives the current Opus and Fable their whole window, unless the home sized them', () => {
    const [opus, fable] = Object.keys(fresh.fill.modelSettings);
    expect(opus).toStartWith('claude-opus-');
    expect(fable).toStartWith('claude-fable-');
    expect(Object.values(fresh.fill.modelSettings)).toEqual([
      { autoCompactWindow: 1_000_000 },
      { autoCompactWindow: 1_000_000 }
    ]);
    const sized = { [opus ?? '']: { autoCompactWindow: 400_000 }, [fable ?? '']: { effortLevel: 'max' } };
    expect(settingsOf({ local: { modelSettings: sized } }).fill.modelSettings).toEqual({
      [fable ?? '']: { autoCompactWindow: 1_000_000 }
    });
    expect(settingsOf({ settings: { autoCompactWindow: 300_000 } }).fill).not.toHaveProperty('modelSettings');
  });

  test('sets a missing or retired Haiku-tier model and keeps an operator choice', () => {
    const haikuOf = (value: string) => settingsOf({ settings: { env: { [HAIKU]: value } } }).fill.env[HAIKU];
    const current = fresh.fill.env[HAIKU];
    expect(current).toStartWith('claude-sonnet-');
    expect(haikuOf('claude-sonnet-4-6')).toBe(current);
    expect(haikuOf('claude-sonnet-5-5')).toBe(current);
    expect(haikuOf(current)).toBeUndefined();
    expect(haikuOf('claude-haiku-5-5')).toBeUndefined();
    // Left in the local file, the retired value would win over the new one.
    const local = settingsOf({ local: { env: { [HAIKU]: 'claude-sonnet-5-5' } } });
    expect(local.fill.env[HAIKU]).toBe(current);
    expect(local.remove).toEqual([{ file: 'settings.local.json', env: HAIKU }]);
    const beside = settingsOf({
      settings: { env: { [HAIKU]: 'claude-haiku-5-5' } },
      local: { env: { [HAIKU]: 'claude-sonnet-5-5' } }
    });
    expect(beside.fill.env).not.toHaveProperty(HAIKU);
  });

  test('names each settings file that still sets the retired traffic kill', () => {
    const kill = { env: { [TRAFFIC_KILL]: '0' } };
    expect(fresh.remove).toEqual([]);
    expect(fresh.userTrafficKill).toBe(false);
    expect(settingsOf({ settings: kill, local: kill }).remove).toEqual([
      { file: 'settings.local.json', env: TRAFFIC_KILL },
      { file: 'settings.json', env: TRAFFIC_KILL }
    ]);
    expect(settingsOf({}, ['--claude-dir', claudeDirWith(kill)]).userTrafficKill).toBe(true);
  });
});

describe('home-baseline --write', () => {
  const text = (home: string, name = 'settings.json'): string => readFileSync(join(home, '.claude', name), 'utf-8');
  const read = (home: string, name?: string) => JSON.parse(text(home, name));
  const write = (home: string, user: object = {}) =>
    run(home, ['--write', '--claude-dir', claudeDirWith(user)]).settings;
  const backups = (home: string): string[] =>
    existsSync(join(home, '.state', 'updates')) ? readdirSync(join(home, '.state', 'updates')) : [];

  /** A home as init wrote it for an operator whose user settings already held the denies and the sandbox. */
  const LEANING = {
    model: 'fable',
    permissions: { allow: ['Bash(make *)'], ask: ['Bash(sudo *)'], deny: ['Bash(gh *)'] },
    env: { [HAIKU]: 'claude-sonnet-5-5', DISABLE_TELEMETRY: '1' },
    sandbox: { excludedCommands: ['xcodebuild *'], filesystem: { denyRead: ['.state/secrets'] } }
  };
  const USER = { permissions: { deny: ['Read(~/.aws/**)'] }, sandbox: { enabled: true } };

  test('writes into the home what it borrowed from the user settings, keeping everything it had', () => {
    const home = scratchHome({ settings: LEANING });
    const report = write(home, USER);
    expect(report.written).toEqual([join('.claude', 'settings.local.json'), join('.claude', 'settings.json')]);
    const after = read(home);
    expect(after.model).toBe('fable');
    expect(after.permissions.allow[0]).toBe('Bash(make *)');
    expect(after.permissions.deny[0]).toBe('Bash(gh *)');
    expect(after.permissions.deny).toContain('Read(~/.aws/**)');
    expect(after.permissions.ask).toContain('Bash(sudo *)');
    expect(after.permissions.deny).not.toContain('Bash(sudo *)');
    expect(after.env[HAIKU]).not.toBe('claude-sonnet-5-5');
    expect(after.sandbox.excludedCommands).toEqual(['xcodebuild *']);
    expect(after.sandbox.filesystem.denyRead).toEqual(['.state/secrets']);
    expect(after.sandbox.credentials.files).toEqual([{ path: '.state/secrets', mode: 'deny' }]);
    if (process.platform !== 'win32') {
      expect(after.sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false });
    }
    expect(report.newDenies).toContain('Read(~/.gnupg/**)');
    expect(report.newDenies).not.toContain('Read(~/.aws/**)');
  });

  test('a second run lacks nothing, writes nothing and backs nothing up', () => {
    const home = scratchHome({ settings: LEANING });
    write(home, USER);
    const once = [text(home), text(home, 'settings.local.json')];
    expect(write(home, USER)).toMatchObject({
      remove: [],
      retiredGrants: [],
      fill: {},
      statusLine: null,
      written: []
    });
    expect([text(home), text(home, 'settings.local.json')]).toEqual(once);
    expect(backups(home)).toHaveLength(1);
  });

  test('a dry run writes neither file', () => {
    const home = scratchHome({ settings: LEANING });
    expect(run(home).settings.written).toEqual([]);
    expect(run(home).settings).not.toHaveProperty('backup');
    expect(read(home)).toEqual(LEANING);
    expect(existsSync(join(home, '.claude', 'settings.local.json'))).toBe(false);
  });

  test('backs both files up as they were, and clears what older releases left in the local one', () => {
    const local = { env: { [TRAFFIC_KILL]: '1', [HAIKU]: 'claude-sonnet-4-6', AGENT_CODE_PATH: '/code' } };
    const home = scratchHome({ settings: LEANING, local });
    const { backup } = write(home);
    expect(JSON.parse(readFileSync(join(backup, 'settings.json'), 'utf-8'))).toEqual(LEANING);
    expect(JSON.parse(readFileSync(join(backup, 'settings.local.json'), 'utf-8'))).toEqual(local);
    expect(read(home, 'settings.local.json').env).toEqual({ AGENT_CODE_PATH: '/code' });
  });

  test("an upgrade's own backup folder holds the copies, and one outside the home's updates is never used", () => {
    const into = (home: string, folder: string) =>
      run(home, ['--write', '--claude-dir', claudeDirWith({}), '--backup', folder]).settings.backup;
    const home = scratchHome({ settings: LEANING, local: { model: 'opus' } });
    const upgrade = join(home, '.state', 'updates', '1.6.2-to-1.7.0-20261223-120000');
    mkdirSync(join(upgrade, '.claude'), { recursive: true });
    writeFileSync(join(upgrade, '.claude', 'settings.json'), '{"before":"the upgrade"}');
    const backup = into(home, upgrade);
    expect(backup).toStartWith(join(upgrade, 'baseline-'));
    expect(backups(home)).toEqual(['1.6.2-to-1.7.0-20261223-120000']);
    expect(readFileSync(join(upgrade, '.claude', 'settings.json'), 'utf-8')).toBe('{"before":"the upgrade"}');
    expect(JSON.parse(readFileSync(join(backup, 'settings.json'), 'utf-8'))).toEqual(LEANING);
    expect(JSON.parse(readFileSync(join(backup, 'settings.local.json'), 'utf-8'))).toEqual({ model: 'opus' });

    const refused = (folder: (home: string) => string): void => {
      const other = scratchHome({ settings: LEANING });
      expect(into(other, folder(other))).toStartWith(join(other, '.state', 'updates', 'baseline-'));
    };
    refused((other) => join(other, '.claude'));
    refused((other) => join(other, '.state', 'updates'));
    refused((other) => join(other, '.state', 'updates', 'missing'));
    refused((other) => {
      const link = join(other, '.state', 'updates', 'linked');
      mkdirSync(join(other, '.state', 'updates'), { recursive: true });
      symlinkSync(scratchHome(), link, 'junction');
      return link;
    });
  });

  test('renames a retired grant where it stands, in either file, so its successor counts as decided', () => {
    const retired = `Skill(${PLUGIN_NAME}:tax)`;
    const current = `Skill(${PLUGIN_NAME}:finances)`;
    const lists = { permissions: { allow: [retired, 'Bash(make *)'] } };
    const [shared, local] = [scratchHome({ settings: lists }), scratchHome({ local: lists })];
    write(shared);
    expect(read(shared).permissions.allow.slice(0, 2)).toEqual([current, 'Bash(make *)']);
    expect(write(local).retiredGrants).toEqual([
      { file: 'settings.local.json', list: 'allow', entry: retired, replacement: [current] }
    ]);
    expect(read(local, 'settings.local.json').permissions.allow).toEqual([current, 'Bash(make *)']);
    expect(read(local).permissions.allow).not.toContain(current);
    expect(write(local).written).toEqual([]);

    const gated = scratchHome({ local: { permissions: { ask: [retired] } } });
    write(gated);
    expect(read(gated, 'settings.local.json').permissions.ask).toEqual([current]);
    expect(read(gated).permissions.allow).not.toContain(current);
  });

  test('one line puts both files back as they were, the one that was not there included', () => {
    const home = scratchHome({ settings: LEANING });
    const { restore } = write(home);
    expect(existsSync(join(home, '.claude', 'settings.local.json'))).toBe(true);
    expect(spawnSync('sh', ['-c', restore]).status).toBe(0);
    expect(read(home)).toEqual(LEANING);
    expect(existsSync(join(home, '.claude', 'settings.local.json'))).toBe(false);
  });

  test.skipIf(process.platform === 'win32')('a write that fails partway still says how to put the files back', () => {
    const home = scratchHome({ settings: LEANING });
    chmodSync(join(home, '.claude'), 0o555);
    const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, '--claude-dir', claudeDirWith(), '--write'], {
      encoding: 'utf-8'
    });
    chmodSync(join(home, '.claude'), 0o755);
    expect(proc.status).toBe(1);
    expect(proc.stderr).toMatch(/To put them back: \( .*settings\.json/);
  });

  test("names a user-level window for every model, which the home's own windows outrank", () => {
    const { overrides } = write(scratchHome(), { autoCompactWindow: 200_000 });
    expect(overrides).toEqual([{ key: 'autoCompactWindow', user: 200_000, home: expect.any(Object) }]);
  });

  test("records a dropped plugin even when the settings can't be completed", () => {
    const home = scratchHome({ settings: { sandbox: false } });
    mkdirSync(join(home, '.state'));
    writeFileSync(join(home, '.state', 'version.json'), '{"templateVersion":"1.0.0"}');
    const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, '--claude-dir', claudeDirWith(), '--write'], {
      encoding: 'utf-8'
    });
    expect(proc.stderr.trim().split('\n'), 'one line, no source').toHaveLength(1);
    expect(proc.status).toBe(1);
    expect(JSON.parse(readFileSync(join(home, '.state', 'version.json'), 'utf-8')).plugin).toBe(PLUGIN_NAME);
  });

  test("names each single value the home now sets otherwise than the operator's user settings", () => {
    const user = { cleanupPeriodDays: 7, idleCompaction: false, sandbox: { autoAllowBashIfSandboxed: false } };
    const home = scratchHome();
    const windows = process.platform === 'win32';
    expect(write(home, user).overrides).toEqual([
      { key: 'cleanupPeriodDays', user: 7, home: 99999 },
      ...(windows ? [] : [{ key: 'sandbox.autoAllowBashIfSandboxed', user: false, home: true }])
    ]);
    expect(write(home, user).overrides).toEqual([]);
  });

  test("adds the agent's status line to the local file, re-points one of its own, and keeps the operator's", () => {
    const fresh = scratchHome();
    write(fresh);
    const { statusLine } = read(fresh, 'settings.local.json');
    expect(statusLine.command).toEndWith('/src/cli.ts" statusline');
    expect(read(fresh)).not.toHaveProperty('statusLine');

    const stale = { type: 'command', command: 'bun "/old/plugin/src/cli.ts" statusline', padding: 1 };
    const moved = scratchHome({ settings: { statusLine: stale } });
    write(moved);
    expect(read(moved).statusLine).toEqual({ ...stale, ...statusLine });

    const own = { type: 'command', command: '~/.claude/statusline.sh' };
    const kept = scratchHome({ local: { statusLine: own } });
    write(kept);
    expect(read(kept, 'settings.local.json')).toEqual({ statusLine: own });
  });

  test("reads the reports folder from the home's settings, where init has just written it", () => {
    const home = scratchHome();
    mkdirSync(join(home, '.claude'));
    const env = { AGENT_REPORTS: join(home, 'out') };
    writeFileSync(join(home, '.claude', 'settings.local.json'), JSON.stringify({ env }));
    write(home);
    expect(read(home).plansDirectory).toBe('./out/plans');
  });

  test('settings that do not parse stop the run with nothing written', () => {
    const home = scratchHome({ local: { env: { [TRAFFIC_KILL]: '1' } } });
    writeFileSync(join(home, '.claude', 'settings.json'), '{ "model": ');
    const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, '--write'], { encoding: 'utf-8' });
    expect(proc.status).not.toBe(0);
    expect(proc.stderr).toContain('settings.json is not valid JSON');
    expect(text(home)).toBe('{ "model": ');
    expect(read(home, 'settings.local.json').env).toHaveProperty(TRAFFIC_KILL);
    expect(existsSync(join(home, '.gitignore'))).toBe(false);
    expect(backups(home)).toEqual([]);
  });

  test.each([
    ['settings.json', { permissions: { deny: 'Read(~/vault)' } }, 'permissions.deny'],
    ['settings.json', { sandbox: false }, 'sandbox'],
    ['settings.local.json', { sandbox: null }, 'sandbox'],
    ['settings.local.json', { env: [] }, 'env']
  ])('a %s holding %j stops the run and is named, never written over', (file, held, key) => {
    const home = scratchHome(file === 'settings.json' ? { settings: held } : { local: held });
    const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, '--claude-dir', claudeDirWith(), '--write'], {
      encoding: 'utf-8'
    });
    expect(proc.status).not.toBe(0);
    expect(proc.stderr).toContain(`.claude/${file}: "${key}" must be`);
    expect(read(home, file)).toEqual(held);
    expect(existsSync(join(home, '.gitignore'))).toBe(false);
    expect(backups(home)).toEqual([]);
  });

  test("a link that makes two of the settings files one stops the run, the operator's own included", () => {
    const claudeDir = claudeDirWith({ cleanupPeriodDays: 7 });
    const refused = (link: string, target: (home: string) => string): void => {
      const home = scratchHome({ settings: LEANING });
      rmSync(join(home, '.claude', link), { force: true });
      symlinkSync(target(home), join(home, '.claude', link));
      const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, '--claude-dir', claudeDir, '--write'], {
        encoding: 'utf-8'
      });
      expect(proc.status).not.toBe(0);
      expect(proc.stderr).toContain('must be separate files');
    };
    refused('settings.json', () => join(claudeDir, 'settings.json'));
    refused('settings.local.json', (home) => join(home, '.claude', 'settings.json'));
    const linkedFolder = scratchHome();
    symlinkSync(claudeDir, join(linkedFolder, '.claude'), 'junction');
    const proc = spawnSync(process.execPath, [SCRIPT, '--home', linkedFolder, '--claude-dir', claudeDir, '--write']);
    expect(proc.status, 'the whole .claude folder linked to the operator’s').not.toBe(0);
    expect(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'))).toEqual({ cleanupPeriodDays: 7 });
  });

  test("the operator's user folder is refused as a home, since its settings are every project's", () => {
    const user = scratchHome({ settings: LEANING });
    const proc = spawnSync(process.execPath, [SCRIPT, '--home', user, '--write'], {
      encoding: 'utf-8',
      env: { ...process.env, HOME: user, USERPROFILE: user }
    });
    expect(proc.status).not.toBe(0);
    expect(proc.stderr).toContain('an agent needs a folder of its own');
    expect(read(user)).toEqual(LEANING);
  });

  test('a home that is its own CLAUDE_CONFIG_DIR is completed like any other', () => {
    const home = scratchHome({ settings: LEANING });
    const alias = join(scratchHome(), 'alias');
    symlinkSync(home, alias, 'junction');
    expect(run(alias, ['--write', '--claude-dir', join(home, '.claude')]).settings.written).toHaveLength(2);
    expect(run(home, ['--write', '--claude-dir', join(home, '.claude')]).settings.written).toEqual([]);
  });

  test("user settings that don't parse are named, and the home is still completed", () => {
    const claudeDir = claudeDirWith();
    writeFileSync(join(claudeDir, 'settings.json'), '{ "model": ');
    const { settings } = run(scratchHome(), ['--write', '--claude-dir', claudeDir]);
    expect(settings.userProblem).toContain(join(claudeDir, 'settings.json'));
    expect(settings.written).toHaveLength(2);
  });

  test("each platform's own denies are read from its block, whichever one runs the tests", () => {
    const playbook = readFileSync(resolve(import.meta.dir, '..', 'references', 'playbooks', 'settings.md'), 'utf-8');
    const tail = (anchor: string): string => fencedJsonAfter<string[]>(playbook, anchor).join('\n');
    expect(tail('`macos`:')).toContain('Library/Keychains');
    expect(tail('`linux` / `wsl`:')).toContain('keyrings');
    expect(tail('`windows` (Git Bash')).toContain('Credentials');
  });

  test('nothing is written in a home another plugin recorded', () => {
    const home = scratchHome({ settings: LEANING, gitignore: '.state/\n' });
    mkdirSync(join(home, '.state'));
    writeFileSync(join(home, '.state', 'version.json'), JSON.stringify({ plugin: 'agent-other' }));
    expect(write(home).written).toEqual([]);
    expect(read(home)).toEqual(LEANING);
    expect(gitignoreOf(home)).toBe('.state/\n');
  });
});

describe('home-baseline identity', () => {
  const withBaseline = (content: string, dir = '.state'): { home: string; file: string } => {
    const home = scratchHome();
    mkdirSync(join(home, dir));
    const file = join(home, dir, 'version.json');
    writeFileSync(file, content);
    return { home, file };
  };
  const BASELINE = { templateVersion: '0.6.4', initializedAt: '2026-01-01', history: [] };

  test('records this plugin first in a baseline that lacks it, keeping every other field', () => {
    const { home, file } = withBaseline(JSON.stringify(BASELINE));
    expect(run(home, ['--write']).identity).toEqual({ state: 'stamped' });
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({ plugin: `${PLUGIN_NAME}`, ...BASELINE });
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf-8')))[0]).toBe('plugin');
    expect(run(home, ['--write']).identity).toEqual({ state: 'current' });
  });

  test('a dry run reports the missing record and writes nothing', () => {
    const before = JSON.stringify(BASELINE);
    const { home, file } = withBaseline(before);
    expect(run(home).identity).toEqual({ state: 'missing' });
    expect(readFileSync(file, 'utf-8')).toBe(before);
  });

  test('never rewrites a baseline recorded for another plugin', () => {
    const before = JSON.stringify({ plugin: 'agent-other', ...BASELINE });
    const { home, file } = withBaseline(before);
    expect(run(home, ['--write']).identity).toEqual({ state: 'mismatch', recorded: 'agent-other' });
    expect(readFileSync(file, 'utf-8')).toBe(before);
  });

  test('stamps an empty plugin record instead of reporting it as another plugin', () => {
    const { home, file } = withBaseline(JSON.stringify({ ...BASELINE, plugin: '' }));
    expect(run(home, ['--write']).identity).toEqual({ state: 'stamped' });
    expect(JSON.parse(readFileSync(file, 'utf-8')).plugin).toBe(`${PLUGIN_NAME}`);
  });

  test('replaces a non-string plugin value', () => {
    const { home, file } = withBaseline(JSON.stringify({ ...BASELINE, plugin: 7 }));
    expect(run(home, ['--write']).identity).toEqual({ state: 'stamped' });
    expect(JSON.parse(readFileSync(file, 'utf-8')).plugin).toBe(`${PLUGIN_NAME}`);
  });

  test('leaves an unreadable baseline alone and creates none where there is none', () => {
    const { home, file } = withBaseline('not json');
    expect(run(home, ['--write']).identity).toEqual({ state: 'unreadable' });
    expect(readFileSync(file, 'utf-8')).toBe('not json');
    const bare = scratchHome();
    expect(run(bare, ['--write']).identity).toEqual({ state: 'no-baseline' });
    expect(existsSync(join(bare, '.state', 'version.json'))).toBe(false);
  });
});
