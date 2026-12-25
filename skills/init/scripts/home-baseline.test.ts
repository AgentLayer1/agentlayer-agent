import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentSlug, pluginName } from '../../../src/shared/naming';
import { reconcileHomeGitignore } from '../../../src/home/gitignore';
import { baselineGap, homeFiles } from './claude-baseline';
import { fencedJsonAfter } from './fenced-json';

const PLUGIN_NAME = pluginName();
const AGENT_SLUG = agentSlug();

const SCRIPT = resolve(import.meta.dir, 'home-baseline.ts');
const HAIKU = 'ANTHROPIC_DEFAULT_HAIKU_MODEL';
const TRAFFIC_KILL = 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC';
const TEMPLATE_PATH = resolve(import.meta.dir, '..', '..', '..', 'templates', '.gitignore');
const TEMPLATE = readFileSync(TEMPLATE_PATH, 'utf-8');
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
const baseline = (home: string, extra: string[] = [], claudeDir = claudeDirWith(), reports?: string) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'AGENT_REPORTS'));
  return spawnSync(process.execPath, [SCRIPT, '--home', home, ...extra], {
    encoding: 'utf-8',
    env: { ...env, CLAUDE_CONFIG_DIR: claudeDir, ...(reports ? { AGENT_REPORTS: reports } : {}) }
  });
};
/** The script's report, with what the home lacked before it ran. */
const run = (home: string, extra: string[] = [], claudeDir?: string, reports?: string) => {
  const saved = process.env.AGENT_REPORTS;
  delete process.env.AGENT_REPORTS;
  if (reports) {
    process.env.AGENT_REPORTS = reports;
  }
  const gap: Record<string, any> = baselineGap(home, homeFiles(home));
  const gitignore = reconcileHomeGitignore(home, TEMPLATE_PATH, false);
  delete process.env.AGENT_REPORTS;
  if (saved !== undefined) {
    process.env.AGENT_REPORTS = saved;
  }
  const proc = baseline(home, extra, claudeDir, reports);
  expect(proc.stderr).toBe('');
  return { ...gap, gitignore, ...JSON.parse(proc.stdout) };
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
  const settingsOf = (files: { settings?: object; local?: object } = {}, claudeDir?: string) =>
    run(scratchHome(files), [], claudeDir);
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
    const covered = settingsOf({}, claudeDirWith(everything));
    expect(covered.fill).toEqual(fresh.fill);
    expect(covered.changes.find((line: string) => line.startsWith('Blocks'))).toContain('all in your own settings too');
    const broken = claudeDirWith();
    writeFileSync(join(broken, 'settings.json'), '{ not json');
    expect(settingsOf({}, broken).fill).toEqual(fresh.fill);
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
    expect(run(inside, [], undefined, join(inside, 'out', 'reports')).fill.plansDirectory).toBe('./out/reports/plans');
    const outside = run(scratchHome(), [], undefined, join(tmpdir(), 'elsewhere', 'reports'));
    expect(outside.fill.plansDirectory).toBeUndefined();
  });

  test("a value either home file sets is the operator's, whatever it is", () => {
    expect(fresh.fill).toMatchObject({ model: 'opus', effortLevel: 'high', verbose: true, enableArtifact: false });
    const { fill } = settingsOf({
      settings: { model: 'fable', idleCompaction: true, cleanupPeriodDays: 30, env: { DISABLE_TELEMETRY: '0' } },
      local: {
        verbose: false,
        enableArtifact: true,
        plansDirectory: './.claude/plans',
        permissions: { allow: MISSING_GRANTS }
      }
    });
    ['model', 'verbose', 'idleCompaction', 'cleanupPeriodDays', 'enableArtifact', 'plansDirectory'].forEach((key) =>
      expect(fill).not.toHaveProperty(key)
    );
    expect(fill.env).not.toHaveProperty('DISABLE_TELEMETRY');
    expect(fill.env).toHaveProperty('DISABLE_ERROR_REPORTING', '1');
    MISSING_GRANTS.forEach((grant) => expect(fill.permissions.allow).not.toContain(grant));
  });

  test('fills no key Claude Code ignores in a project, nor the theme the operator picked at first run', () => {
    ['bashEditDiffEnabled', 'autoMode', 'theme'].forEach((key) => expect(fresh.fill).not.toHaveProperty(key));
    expect(fresh.fill.permissions).not.toHaveProperty('defaultMode');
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
    expect(fresh.manual).toEqual([]);
    expect(settingsOf({ settings: kill, local: kill }).remove).toEqual([
      { file: 'settings.local.json', env: TRAFFIC_KILL },
      { file: 'settings.json', env: TRAFFIC_KILL }
    ]);
    expect(settingsOf({}, claudeDirWith(kill)).manual).toEqual([expect.stringContaining('Delete that line')]);
  });
});

describe('home-baseline --write', () => {
  const text = (home: string, name = 'settings.json'): string => readFileSync(join(home, '.claude', name), 'utf-8');
  const read = (home: string, name?: string) => JSON.parse(text(home, name));
  const write = (home: string, user: object = {}) =>
    run(home, ['--write'], claudeDirWith(user));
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
    const blockedFor = (deny: string[]): string =>
      run(scratchHome(), [], claudeDirWith({ permissions: { deny } })).changes.find((line: string) =>
        line.startsWith('Blocks')
      );
    const [spared, ...theirs]: string[] = run(scratchHome()).fill.permissions.deny;
    expect(blockedFor(theirs)).toMatch(/^Blocks \d+ commands and paths \(new to you: /);
    expect(blockedFor(theirs)).toContain(`new to you: ${spared}). To lift one`);
    expect(blockedFor([])).toMatch(/^Blocks \d+ commands and paths\. To lift one/);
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
      changes: [],
      written: []
    });
    expect([text(home), text(home, 'settings.local.json')]).toEqual(once);
    expect(backups(home)).toHaveLength(1);
  });

  test('a dry run writes neither file', () => {
    const home = scratchHome({ settings: LEANING });
    expect(run(home).written).toEqual([]);
    expect(run(home)).not.toHaveProperty('restore');
    expect(read(home)).toEqual(LEANING);
    expect(existsSync(join(home, '.claude', 'settings.local.json'))).toBe(false);
  });

  test('backs both files up as they were, and clears what older releases left in the local one', () => {
    const local = { env: { [TRAFFIC_KILL]: '1', [HAIKU]: 'claude-sonnet-4-6', AGENT_CODE_PATH: '/code' } };
    const home = scratchHome({ settings: LEANING, local });
    write(home);
    const [folder = ''] = backups(home);
    const copyOf = (name: string) => JSON.parse(readFileSync(join(home, '.state', 'updates', folder, name), 'utf-8'));
    expect(folder).toStartWith('baseline-');
    expect([copyOf('settings.json'), copyOf('settings.local.json')]).toEqual([LEANING, local]);
    expect(read(home, 'settings.local.json').env).toEqual({ AGENT_CODE_PATH: '/code' });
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

  test('says in words what it did, and the same words beforehand in a dry run', () => {
    const retired = `Skill(${PLUGIN_NAME}:tax)`;
    const home = scratchHome({
      settings: { ...LEANING, permissions: { deny: [retired] } },
      local: { env: { [TRAFFIC_KILL]: '1' } },
      gitignore: TEMPLATE
    });
    const before = run(home).changes;
    expect(write(home).changes).toEqual(before);
    const said = before.join('\n');
    [
      `Renames ${retired} to Skill(${PLUGIN_NAME}:finances) in permissions.deny of .claude/settings.json.`,
      `Removes env.${TRAFFIC_KILL} from .claude/settings.local.json`,
      'Points the status line in .claude/settings.local.json',
      'effortLevel = "high"'
    ].forEach((part) => expect(said).toContain(part));
    if (process.platform !== 'win32') {
      expect(said).toContain('sandbox.enabled = true');
      expect(said).toMatch(/Lets sandboxed commands reach .*github\.com/);
    }
    expect(said).not.toContain('.gitignore');
  });

  test('says a value it moves on is set, never that it is gone', () => {
    const said = run(scratchHome({ settings: LEANING })).changes.join('\n');
    expect(said).toContain(`env.${HAIKU} = `);
    expect(said).not.toContain('Removes');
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
    const proc = baseline(home, ['--write']);
    chmodSync(join(home, '.claude'), 0o755);
    expect(proc.status).toBe(1);
    expect(proc.stderr).toMatch(/To put them back: \( .*settings\.json/);
  });

  test("names a user-level window for every model, which the home's own windows outrank", () => {
    const over = write(scratchHome(), { autoCompactWindow: 200_000 }).changes.filter((line: string) => line.includes('over your own'));
    expect(over).toHaveLength(2);
    expect(over[0]).toMatch(/autoCompactWindow = 1000000 in this home, over your own 200000\. To keep yours/);
  });

  test("records a dropped plugin even when the settings can't be completed", () => {
    const home = scratchHome({ settings: { sandbox: false } });
    mkdirSync(join(home, '.state'));
    writeFileSync(join(home, '.state', 'version.json'), '{"templateVersion":"1.0.0"}');
    const proc = baseline(home, ['--write']);
    expect(proc.stderr.trim().split('\n'), 'one line, no source').toHaveLength(1);
    expect(proc.status).toBe(1);
    expect(JSON.parse(readFileSync(join(home, '.state', 'version.json'), 'utf-8')).plugin).toBe(PLUGIN_NAME);
  });

  test("names each single value the home now sets otherwise than the operator's user settings", () => {
    const user = { cleanupPeriodDays: 7, idleCompaction: false, sandbox: { autoAllowBashIfSandboxed: false } };
    const home = scratchHome();
    const over = (): string[] => write(home, user).changes.filter((line: string) => line.includes('over your own'));
    expect(over()).toEqual([
      expect.stringContaining('cleanupPeriodDays = 99999 in this home, over your own 7.'),
      ...(process.platform === 'win32'
        ? []
        : [expect.stringContaining('sandbox.autoAllowBashIfSandboxed = true in this home, over your own false.')])
    ]);
    expect(over()).toEqual([]);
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
    const proc = baseline(home, ['--write']);
    expect(proc.status).not.toBe(0);
    expect(proc.stderr).toContain(`.claude/${file}: "${key}" must be`);
    expect(read(home, file)).toEqual(held);
    expect(existsSync(join(home, '.gitignore'))).toBe(false);
    expect(backups(home)).toEqual([]);
  });

  test("the settings every project reads are never written, whichever way a home leads there", () => {
    const user = scratchHome({ settings: { cleanupPeriodDays: 7 } });
    const shared = join(user, '.claude', 'settings.json');
    const refused = (home: string): void => {
      const proc = spawnSync(process.execPath, [SCRIPT, '--home', home, '--write'], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: user, USERPROFILE: user, CLAUDE_CONFIG_DIR: undefined }
      });
      expect(proc.status).toBe(1);
      expect(proc.stderr).toContain('needs two settings files of its own');
    };
    const linking = (path: string, target: string, type?: 'junction'): string => {
      const home = scratchHome();
      mkdirSync(join(home, path, '..'), { recursive: true });
      symlinkSync(target, join(home, path), type);
      return home;
    };
    refused(user);
    refused(linking('.claude/settings.json', shared));
    refused(linking('.claude', join(user, '.claude'), 'junction'));
    const configured = claudeDirWith({ cleanupPeriodDays: 7 });
    const theirs = baseline(linking('.claude/settings.json', join(configured, 'settings.json')), ['--write'], configured);
    expect(theirs.stderr).toContain('needs two settings files of its own');
    expect(JSON.parse(readFileSync(join(configured, 'settings.json'), 'utf-8'))).toEqual({ cleanupPeriodDays: 7 });
    const own = scratchHome({ settings: LEANING });
    symlinkSync(join(own, '.claude', 'settings.json'), join(own, '.claude', 'settings.local.json'));
    refused(own);
    expect(read(user)).toEqual({ cleanupPeriodDays: 7 });
  });

  test('a home that is its own CLAUDE_CONFIG_DIR is completed like any other', () => {
    const home = scratchHome({ settings: LEANING });
    const alias = join(scratchHome(), 'alias');
    symlinkSync(home, alias, 'junction');
    expect(run(alias, ['--write'], join(home, '.claude')).written).toHaveLength(2);
    expect(run(home, ['--write'], join(home, '.claude')).written).toEqual([]);
  });

  test("user settings that don't parse are named, and the home is still completed", () => {
    const claudeDir = claudeDirWith();
    writeFileSync(join(claudeDir, 'settings.json'), '{ "model": ');
    const report = run(scratchHome(), ['--write'], claudeDir);
    expect(report.manual).toEqual([expect.stringContaining(join(claudeDir, 'settings.json'))]);
    expect(report.written).toHaveLength(2);
  });

  test("each platform's own denies are read from its block, whichever one runs the tests", () => {
    const playbook = readFileSync(resolve(import.meta.dir, '..', 'references', 'playbooks', 'settings.md'), 'utf-8');
    const tail = (anchor: string): string => fencedJsonAfter<string[]>(playbook, anchor).join('\n');
    expect(tail('`macos`:')).toContain('Library/Keychains');
    expect(tail('`linux` / `wsl`:')).toContain('keyrings');
    expect(tail('`windows` (Git Bash')).toContain('Credentials');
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

  const records = (report: { changes: string[] }): boolean => report.changes.some((line) => line.startsWith('Records'));

  test('records this plugin in a baseline that lacks it, keeping every other field, and says so', () => {
    const { home, file } = withBaseline(JSON.stringify(BASELINE));
    expect(records(run(home))).toBe(true);
    expect(readFileSync(file, 'utf-8'), 'a dry run writes nothing').toBe(JSON.stringify(BASELINE));
    expect(records(run(home, ['--write']))).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({ plugin: PLUGIN_NAME, ...BASELINE });
    expect(records(run(home, ['--write']))).toBe(false);
  });

  test("stops at another agent's home, with nothing written", () => {
    const before = JSON.stringify({ plugin: 'agent-other', ...BASELINE });
    const { home, file } = withBaseline(before);
    const proc = baseline(home, ['--write']);
    expect(proc.status).toBe(1);
    expect(proc.stderr).toContain('records agent-other');
    expect(readFileSync(file, 'utf-8')).toBe(before);
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  test.each(['', 7])('replaces a plugin recorded as %j', (plugin) => {
    const { home, file } = withBaseline(JSON.stringify({ ...BASELINE, plugin }));
    run(home, ['--write']);
    expect(JSON.parse(readFileSync(file, 'utf-8')).plugin).toBe(PLUGIN_NAME);
  });

  test('leaves an unreadable baseline alone and names it, and creates none where there is none', () => {
    const { home, file } = withBaseline('not json');
    expect(run(home, ['--write']).manual).toEqual([expect.stringContaining("doesn't parse")]);
    expect(readFileSync(file, 'utf-8')).toBe('not json');
    const bare = scratchHome();
    expect(run(bare, ['--write']).manual).toEqual([]);
    expect(existsSync(join(bare, '.state', 'version.json'))).toBe(false);
  });
});
