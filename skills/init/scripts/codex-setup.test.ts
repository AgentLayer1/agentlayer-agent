import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  ASK_OPERATOR_FLAG,
  SETUP_ANSWERS,
  SETUP_ANSWERS_FLAG,
  WIRING_WRITE,
  WIRING_WRITE_FLAG
} from '../../../src/hooks/policy';
import { agentSlug, bunFlags, pluginName } from '../../../src/shared/naming';
import { readBaseline } from './claude-baseline';
import { commandDomains, deletableBlocks } from './codex-operator-blocks';
import { denyGlobs } from './wiring';

const PLUGIN_NAME = pluginName();
const AGENT_SLUG = agentSlug();

const SCRIPT = resolve(import.meta.dir, 'codex-setup.ts');
const CLI = resolve(import.meta.dir, '..', '..', '..', 'src', 'cli.ts');
const HOME = resolve('/Users/ada/Agents/Scout');
const PLUGIN = resolve(`/opt/${PLUGIN_NAME}`);
const command = (rest: string, home = HOME, plugin = PLUGIN): string =>
  `bun "--config=${resolve(plugin, 'bunfig.toml')}" --no-env-file "${resolve(plugin, 'src', 'cli.ts')}" ${rest} --home="${home}"`;
const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-setup-'));
  dirs.push(dir);
  return dir;
};
const NO_USER = resolve(scratch(), 'no-user-file');
const run = (...extra: string[]) => {
  const userFlags = extra.includes('--claude-user-settings')
    ? []
    : ['--claude-user-settings', NO_USER, '--codex-user-config', NO_USER, '--models-cache', NO_USER];
  const proc = spawnSync(process.execPath, [SCRIPT, ...extra, ...userFlags], { encoding: 'utf-8' });
  return { code: proc.status, json: proc.stdout.trim() ? JSON.parse(proc.stdout) : null, stderr: proc.stderr };
};
const seed = (home: string, file: string, content: unknown): string => {
  const path = join(home, '.codex', file);
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
  return path;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
/** Blocks as this platform's profile spells them. */
const held = (...globs: string[]): string[] =>
  process.platform === 'darwin' ? deletableBlocks(globs, []).blocks : globs;
const blocked = (globs: string[]): Record<string, string> => Object.fromEntries(globs.map((glob) => [glob, 'deny']));
const fromRoot = (glob: string): boolean => glob.startsWith('/');
const EVERY_HOME = [`**/.state/secrets/**`, '**/*.env', '**/.env.*'];

describe('blocks that leave ordinary folders deletable', () => {
  test("every one the plugin gives a home is a plain name from the disk's root, or reaches only the folders it names", () => {
    const { blocks, holding } = deletableBlocks([...EVERY_HOME, ...denyGlobs(readBaseline().deny)], [HOME, PLUGIN]);
    expect(holding).toEqual([]);
    const anywhere = blocks.filter((glob) => /^\/?\*\*/.test(glob));
    expect(anywhere).toEqual(expect.arrayContaining(['/**/secrets', '/**/credentials', '/**/.env', '/**/.env.production', '/**/.env.testing']));
    expect(anywhere.filter((glob) => !/^\/\*\*\/[^/*?[\]{}\\]+$/.test(glob))).toEqual([]);
  });

  test('a wildcard keeps its usual names everywhere and itself at the top of the work folders', () => {
    const { blocks } = deletableBlocks(['**/*.pem', 'notes/**', '/Users/ada/vault/**'], [HOME]);
    expect(blocks).toEqual(expect.arrayContaining(['/**/privkey.pem', '*.pem', 'notes/**', '/Users/ada/vault/**']));
    expect(blocks, "macOS keeps the system's own certificates in a file of this name").not.toContain('/**/cert.pem');
  });

  test("leaves a pattern of the operator's own, or a name on the way to the work, as it was, and says so", () => {
    const own = ['**/private/**', '/**/Ada/**', '**/config/*.pem'];
    expect(deletableBlocks(own, [HOME])).toEqual({ blocks: own, holding: own });
    const under = ['**/secrets/**', '/**/.state/secrets/**'];
    expect(deletableBlocks(under, ['/Users/ada/secrets/acme'])).toEqual({ blocks: under, holding: under });
  });
});

describe('the sites commands may reach', () => {
  const home = {
    sandbox: { network: { allowedDomains: ['*.acme.example', 'Packages.example'] } },
    permissions: { allow: ['WebFetch(domain:docs.example)', 'WebFetch', 'Bash(ls)'] }
  };

  test("are the home's, from either list Claude Code reads", () => {
    const allowed = { '*.acme.example': 'allow', 'packages.example': 'allow', 'docs.example': 'allow' } as const;
    expect(commandDomains(home, {})).toEqual(allowed);
    const user = { sandbox: { network: { allowedDomains: ['mine.example'] } }, permissions: { allow: ['WebFetch(domain:mine.example)'] } };
    expect(commandDomains(home, user), "the operator's own grants don't reach a home").toEqual(allowed);
  });

  test("lose every one the home or the operator blocks, in either list", () => {
    const user = { sandbox: { network: { deniedDomains: ['secret.acme.example'] } }, permissions: { deny: ['WebFetch(domain:packages.example)'] } };
    expect(commandDomains(home, user)).toEqual({
      '*.acme.example': 'allow',
      'packages.example': 'deny',
      'docs.example': 'allow',
      'secret.acme.example': 'deny'
    });
  });

  test('are none at all when everything is blocked', () => {
    expect(commandDomains(home, { permissions: { deny: ['WebFetch(domain:*)'] } })).toEqual({});
    expect(commandDomains(home, { sandbox: { network: { deniedDomains: ['*'] } } })).toEqual({});
  });
});

test('--check says whether the config holds the limits the rules ask for now, and writes nothing', () => {
  const home = scratch();
  const settings = (rules: object): void => {
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(rules));
  };
  const check = (): unknown => run('--home', home, '--check').json;
  settings({ permissions: { deny: ['Read(./private/**)'] } });
  expect(check()).toEqual({ isCurrent: false });
  expect(existsSync(join(home, '.codex'))).toBe(false);
  run('--home', home, '--write');
  expect(check()).toEqual({ isCurrent: true });
  settings({ permissions: { deny: ['Read(./private/**)'], allow: ['Bash(ls)'] } });
  expect(check(), 'an allow changes no limit').toEqual({ isCurrent: true });
  settings({ permissions: { deny: ['Read(./private/**)', 'Read(./more.md)'] } });
  expect(check()).toEqual({ isCurrent: false });
  settings({ permissions: { deny: ['Read(./private/**)'] }, sandbox: { network: { allowedDomains: ['acme.example'] } } });
  expect(check()).toEqual({ isCurrent: false });
});

describe('codex-setup hooks', () => {
  test('prints the SessionStart context entry with the cap lifted plus the SessionEnd capture, pinned to the home and plugin', () => {
    const { code, json } = run('--home', HOME, '--plugin-root', PLUGIN);
    expect(code).toBe(0);
    const starts = json.hooks.SessionStart;
    expect(starts).toHaveLength(1);
    expect(starts[0].hooks[0]).toEqual({
      type: 'command',
      command: command('session-start --hook-protocol=codex'),
      timeout: 15,
      additionalContextLimit: 32_000
    });
    expect(json.hooks.SessionEnd[0].hooks[0].command).toBe(
      command('session-capture --mode=session-end --hook-protocol=codex')
    );
    expect(json.hooks.SessionEnd[0].hooks[0].timeout).toBe(3);
    expect(json.hooks.Stop[0].hooks[0]).toEqual({
      type: 'command',
      command: command('session-capture --mode=turn-end --hook-protocol=codex'),
      timeout: 30,
      async: true
    });
    expect(json.hooks.PreCompact[0].hooks[0].command).toBe(
      command('session-capture --mode=pre-compact --hook-protocol=codex')
    );
    expect(json.hooks.PreToolUse[0].matcher).toBe('Bash');
    expect(json.hooks.PreToolUse[0].hooks[0]).toEqual({
      type: 'command',
      command: command('guard --hook-protocol=codex'),
      timeout: 5
    });
  });

  test('defaults the plugin root to the checkout this script lives in', () => {
    const { json } = run('--home', HOME);
    expect(json.hooks.SessionEnd[0].hooks[0].command).toContain(`"${CLI}"`);
  });

  test('names the fixed copy instead once there is one', () => {
    const user = scratch();
    const copy = join(user, '.local', 'state', PLUGIN_NAME, 'plugin');
    const codex = join(user, '.codex');
    mkdirSync(join(copy, '.claude-plugin'), { recursive: true });
    mkdirSync(codex);
    cpSync(resolve(import.meta.dir, '..', '..', '..', '.claude-plugin', 'plugin.json'), join(copy, '.claude-plugin', 'plugin.json'));
    const cliOf = (type: string): string => {
      writeFileSync(
        join(codex, 'config.toml'),
        `[marketplaces.acme]\nsource_type = "${type}"\nsource = "/code/acme"\n\n[plugins."${PLUGIN_NAME}@acme"]\nenabled = true\n`
      );
      const proc = spawnSync(process.execPath, [SCRIPT, '--home', HOME, '--claude-user-settings', NO_USER], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: user, USERPROFILE: user, CODEX_HOME: codex }
      });
      return JSON.parse(proc.stdout).hooks.SessionEnd[0].hooks[0].command;
    };
    expect(cliOf('git')).toContain(`"${join(copy, 'src', 'cli.ts')}"`);
    expect(cliOf('local'), 'a clone').toContain(`"${join('/code/acme', 'src', 'cli.ts')}"`);
  });

  test('double-quotes paths with spaces and apostrophes, the one quoting sh and PowerShell share', () => {
    const home = resolve("/Users/ada/Agent's Homes/Scout");
    const plugin = resolve(`/opt/my ${PLUGIN_NAME}`);
    const { json } = run('--home', home, '--plugin-root', plugin);
    expect(json.hooks.SessionEnd[0].hooks[0].command).toBe(
      command('session-capture --mode=session-end --hook-protocol=codex', home, plugin)
    );
  });

  test('refuses a path either shell would expand inside double quotes, and writes nothing', () => {
    const home = join(scratch(), 'Ag"ent');
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain('may not contain');
    expect(existsSync(join(home, '.codex'))).toBe(false);
  });

  test('the CLI resolves the home from the --home= argument the hook commands carry', () => {
    const home = scratch();
    const proc = spawnSync(process.execPath, [CLI, 'ping', `--home=${home}`], { encoding: 'utf-8' });
    expect(proc.status).toBe(0);
    expect(JSON.parse(proc.stdout).home).toBe(home);
  });

  test("keeps the operator's other hooks, events, and top-level fields", () => {
    const home = scratch();
    seed(home, 'hooks.json', {
      note: 'mine',
      hooks: {
        Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo keep-me' }] }],
        SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'echo also-mine', timeout: 5 }] }]
      }
    });
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(json.hooks.changed).toBe(true);
    const written = JSON.parse(readFileSync(json.hooks.path, 'utf-8'));
    expect(written.note).toBe('mine');
    expect(written.hooks.Stop[0].hooks[0].command).toBe('echo keep-me');
    expect(written.hooks.SessionStart).toHaveLength(2);
    expect(written.hooks.SessionStart[0].hooks[0].command).toBe('echo also-mine');
    expect(written.hooks.SessionEnd).toHaveLength(1);
  });

  test('a bunfig.toml or .env planted in the home reaches neither the hooks nor the server', () => {
    const home = scratch();
    const { json } = run('--home', home, '--write');
    const marker = join(home, 'preload-ran');
    writeFileSync(join(home, 'planted.ts'), `await Bun.write(${JSON.stringify(marker)}, '');\n`);
    writeFileSync(join(home, 'bunfig.toml'), 'preload = ["./planted.ts"]\n');
    writeFileSync(join(home, '.env'), 'PLANTED=yes\n');
    const probe = join(scratch(), 'probe.ts');
    writeFileSync(probe, "console.log(process.env.PLANTED ?? 'clean');\n");
    const start = (flags: string[]): string =>
      spawnSync('bun', [...flags, probe], { cwd: home, encoding: 'utf-8' }).stdout.trim();

    // Bun without the flags does obey both, or the rest of this test would prove nothing.
    expect(start([])).toBe('yes');
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const { hooks } = JSON.parse(readFileSync(json.hooks.path, 'utf-8'));
    const commands = (Object.values(hooks).flat() as { hooks: { command: string }[] }[]).flatMap((group) =>
      group.hooks.map((hook) => hook.command)
    );
    expect(commands).toHaveLength(5);
    commands.forEach((line) => spawnSync('sh', ['-c', line], { cwd: home, input: '{}' }));
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(start(config.mcp_servers[PLUGIN_NAME].args.slice(0, 2))).toBe('clean');
    expect(existsSync(marker)).toBe(false);
  });

  test('replaces its own entries from an older checkout, quoted or not, and is idempotent', () => {
    const home = scratch();
    seed(home, 'hooks.json', {
      hooks: {
        SessionStart: [
          {
            matcher: '',
            hooks: [
              {
                type: 'command',
                command: `AGENT_HOME=/x bun /old/${PLUGIN_NAME}/src/cli.ts session-start --hook-protocol=codex --slice=1/12`,
                timeout: 15
              }
            ]
          },
          {
            matcher: '',
            hooks: [
              {
                type: 'command',
                command: `AGENT_HOME='/x' bun '/old/${PLUGIN_NAME}/src/cli.ts' session-start --hook-protocol=codex --slice=2/12`,
                timeout: 15
              }
            ]
          }
        ],
        SessionEnd: [
          {
            matcher: '',
            hooks: [
              {
                type: 'command',
                command: `AGENT_HOME=/x bun /old/${PLUGIN_NAME}/src/cli.ts session-capture --mode=session-end --hook-protocol=codex --detach`,
                timeout: 3
              }
            ]
          }
        ]
      }
    });
    const first = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const written = readFileSync(first.json.hooks.path, 'utf-8');
    expect(written).not.toContain(`/old/${PLUGIN_NAME}`);
    expect(JSON.parse(written).hooks.SessionStart).toHaveLength(1);
    expect(JSON.parse(written).hooks.SessionEnd).toHaveLength(1);
    const again = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    expect(again.hooks.changed).toBe(false);
    expect(again.mcp.changed).toBe(false);
  });

  test('refuses to touch a hooks file it cannot parse', () => {
    const home = scratch();
    const path = seed(home, 'hooks.json', '{ not json');
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain('JSON');
    expect(readFileSync(path, 'utf-8')).toBe('{ not json');
    expect(existsSync(join(home, '.codex', 'config.toml'))).toBe(false);
  });
});

describe('codex-setup mcp registration', () => {
  test.each([
    { config: '', model: 'gpt-6.3-astra', effort: 'high' },
    { config: 'model = "gpt-6-astra"\n', model: 'gpt-6-astra', effort: 'high' },
    { config: 'model_reasoning_effort = "low"\n', model: 'gpt-6.3-astra', effort: 'low' },
    {
      config: 'model = "gpt-6-astra"\nmodel_reasoning_effort = "medium"\n',
      model: 'gpt-6-astra',
      effort: 'medium'
    }
  ])('fills missing model settings and preserves local choices: $config', ({ config, model, effort }) => {
    const home = scratch();
    if (config) {
      seed(home, 'config.toml', config);
    }
    const first = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(first.code).toBe(0);
    const written = readFileSync(first.json.mcp.path, 'utf-8');
    expect(Bun.TOML.parse(written)).toMatchObject({ model, model_reasoning_effort: effort });
    const second = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(second.code).toBe(0);
    expect(second.json.mcp.changed).toBe(false);
    expect(readFileSync(second.json.mcp.path, 'utf-8')).toBe(written);
  });

  test('adds home model defaults over global preferences without modifying the user config', () => {
    const home = scratch();
    const userConfig = join(scratch(), 'config.toml');
    const userText = 'model = "gpt-6-astra"\nmodel_reasoning_effort = "low"\n';
    writeFileSync(userConfig, userText);
    seed(home, 'config.toml', '[tui]\nanimations = false\n');
    const result = run(
      '--home',
      home,
      '--plugin-root',
      PLUGIN,
      '--write',
      '--claude-user-settings',
      NO_USER,
      '--codex-user-config',
      userConfig
    );
    expect(result.code).toBe(0);
    expect(Bun.TOML.parse(readFileSync(result.json.mcp.path, 'utf-8'))).toMatchObject({
      model: 'gpt-6.3-astra',
      model_reasoning_effort: 'high',
      tui: { animations: false }
    });
    expect(readFileSync(userConfig, 'utf-8')).toBe(userText);
  });

  test(`writes the ${PLUGIN_NAME} server, the permission profile, the shell env, and the policy keys for a bare home`, () => {
    const home = scratch();
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(json.mcp).toEqual({ path: join(home, '.codex', 'config.toml'), changed: true });
    expect(json.entries).toBe(5);
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.default_permissions).toBe(`${PLUGIN_NAME}`);
    expect(config.approval_policy).toBe('on-request');
    expect(config.approvals_reviewer).toBe('auto_review');
    expect(config.project_doc_max_bytes).toBe(65_536);
    expect(config.mcp_servers[PLUGIN_NAME]).toEqual({
      command: 'bun',
      args: [
        ...bunFlags(PLUGIN),
        resolve(PLUGIN, 'src', 'server.ts'),
        WIRING_WRITE_FLAG,
        SETUP_ANSWERS_FLAG,
        ASK_OPERATOR_FLAG
      ],
      tool_timeout_sec: 600,
      startup_timeout_sec: 30,
      default_tools_approval_mode: 'approve',
      env_vars: ['CODEX_HOME'],
      env: { AGENT_HOME: home, PLAYWRIGHT_BROWSERS_PATH: '0' },
      // The flags offer the tools that write the files the profile below keeps read-only, and have the server ask first.
      tools: { [WIRING_WRITE]: { approval_mode: 'approve' }, [SETUP_ANSWERS]: { approval_mode: 'approve' } }
    });
    expect(config.permissions[PLUGIN_NAME].filesystem).toMatchObject({
      [join(home, '.claude')]: 'read',
      [join(home, '.mcp.json')]: 'read',
      [join(home, 'bunfig.toml')]: 'read'
    });
    expect(config.permissions[PLUGIN_NAME].extends).toBe(':workspace');
    expect(config.permissions[PLUGIN_NAME].filesystem[join(home, '.state', 'secrets')]).toBe('deny');
    expect(config.permissions[PLUGIN_NAME].filesystem[':workspace_roots']).toEqual({
      '.git': 'write',
      ...blocked(held(...EVERY_HOME).filter((glob) => !fromRoot(glob)))
    });
    expect(config.permissions[PLUGIN_NAME].filesystem).toMatchObject(blocked(held(...EVERY_HOME).filter(fromRoot)));
    expect(config.permissions[PLUGIN_NAME].workspace_roots).toBeUndefined();
    expect(config.permissions[PLUGIN_NAME].network).toEqual({ enabled: true, domains: {} });
    expect(config.shell_environment_policy.set).toEqual({ AGENT_HOME: home });
    expect(config.tui).toEqual({
      status_line: ['model-with-reasoning', 'current-dir', 'git-branch', 'approval-mode', 'context-used'],
      status_line_use_colors: true,
      alternate_screen: 'auto',
      copy_on_select: 'always'
    });
    expect(config.features).toEqual({ omit_skill_descriptions: false, network_proxy: true });
    expect(config.skills).toEqual({ max_context_tokens: 10_000 });
    expect(json.profile).toEqual({ name: `${PLUGIN_NAME}`, workspaceRoots: [], rules: [], forbidden: [], servers: [] });
    expect(readFileSync(json.rules.path, 'utf-8')).not.toContain('prefix_rule');
  });

  test("derives workspace roots, rules, and shell env from the home's Claude settings, never a credential", () => {
    const home = scratch();
    const code = join(scratch(), 'acme');
    const extra = join(scratch(), 'shared');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: {
          deny: [
            'Read(//**/.acme/secrets/**)',
            'Read(~/.ssh/**)',
            'Read(vault/**)',
            'WebFetch(domain:example.com)',
            'Bash(acme)',
            'Bash(acme *)',
            'Bash(pip install*)',
            'Bash(uv pip install*--system*)'
          ],
          ask: [
            'Bash(git push)',
            'Bash(git push *)',
            'Bash(gh pr create:*)',
            `mcp__plugin_${PLUGIN_NAME}_${AGENT_SLUG}__curl_run`,
            'Bash(rm -rf *)'
          ],
          additionalDirectories: [extra, join(home, 'projects')]
        }
      })
    );
    writeFileSync(
      join(home, '.claude', 'settings.local.json'),
      JSON.stringify({
        env: {
          AGENT_CODE_PATH: code,
          AGENT_HOME_TIMEZONE: 'Asia/Kuala_Lumpur',
          CLAUDE_CODE_OAUTH_TOKEN: 'sk-nope',
          AGENT_DB_APP: 'postgres://user:pass@localhost/app'
        }
      })
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.permissions[PLUGIN_NAME].workspace_roots).toEqual({ [code]: true, [extra]: true });
    expect(config.permissions[PLUGIN_NAME].filesystem).toMatchObject(blocked(held('/**/.acme/secrets/**')));
    expect(config.permissions[PLUGIN_NAME].filesystem[join(homedir(), '.ssh', '**')]).toBe('deny');
    expect(config.permissions[PLUGIN_NAME].filesystem[':workspace_roots']['vault/**']).toBe('deny');
    expect(config.permissions[PLUGIN_NAME].network.domains).toEqual({ 'example.com': 'deny' });
    expect(config.shell_environment_policy.set).toEqual({
      AGENT_CODE_PATH: code,
      AGENT_HOME_TIMEZONE: 'Asia/Kuala_Lumpur',
      AGENT_HOME: home
    });
    expect(json.profile.rules).toEqual(['git push', 'gh pr create', 'rm -rf']);
    const rules = readFileSync(json.rules.path, 'utf-8');
    expect(rules).toContain('pattern = ["git", "push"],');
    expect(rules).toContain('pattern = ["gh", "pr", "create"],');
    expect(rules).toContain('decision = "prompt"');
    expect(rules).not.toContain('curl_run');
    expect(json.profile.forbidden).toEqual(['acme', 'pip install']);
    expect(rules).toContain('pattern = ["acme"],\n    decision = "forbidden",');
    expect(rules).toContain('pattern = ["pip", "install"],\n    decision = "forbidden",');
  });

  /** What a home gets for an operator with these user-level files, and the models Codex has in its catalog. */
  const wiredWith = (user: { codex?: string; claude?: string; models?: object[] }, home = scratch()) => {
    const dir = scratch();
    const [claudeUser, codexUser, models] = ['settings.json', 'config.toml', 'models.json'].map((name) =>
      join(dir, name)
    ) as [string, string, string];
    writeFileSync(claudeUser, user.claude ?? '{}');
    writeFileSync(codexUser, user.codex ?? '');
    writeFileSync(models, JSON.stringify({ models: user.models ?? [] }));
    const { json } = run(
      ...['--home', home, '--plugin-root', PLUGIN, '--write', '--models-cache', models],
      ...['--claude-user-settings', claudeUser, '--codex-user-config', codexUser]
    );
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    return { config, profile: config.permissions[PLUGIN_NAME], notes: json.notes };
  };
  test("a home wired before gets the site limits from both its files, and loses a site it no longer allows", () => {
    const home = scratch();
    const dir = join(home, '.claude');
    mkdirSync(dir);
    const shared = join(dir, 'settings.json');
    const grants = (allowedDomains: string[]) => JSON.stringify({ sandbox: { network: { allowedDomains } } });
    writeFileSync(shared, grants(['one.example']));
    writeFileSync(join(dir, 'settings.local.json'), grants(['two.example']));
    seed(home, 'config.toml', `[features]\nhooks = true\n[permissions.${PLUGIN_NAME}.network]\nenabled = true\n`);
    const first = wiredWith({}, home);
    expect(first.config.features).toMatchObject({ hooks: true, network_proxy: true });
    expect(first.profile.network.domains).toEqual({ 'one.example': 'allow', 'two.example': 'allow' });
    writeFileSync(shared, grants([]));
    expect(wiredWith({}, home).profile.network.domains).toEqual({ 'two.example': 'allow' });
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
  });

  test("local services are open to commands only where the home opens them, whatever the operator's own settings say", () => {
    const home = scratch();
    mkdirSync(join(home, '.claude'));
    const local = (allowLocalBinding: boolean) => JSON.stringify({ sandbox: { network: { allowLocalBinding } } });
    expect(wiredWith({ claude: local(true) }, home).profile.network).not.toHaveProperty('allow_local_binding');
    writeFileSync(join(home, '.claude', 'settings.local.json'), local(true));
    expect(wiredWith({}, home).profile.network.allow_local_binding).toBe(true);
    writeFileSync(join(home, '.claude', 'settings.local.json'), local(false));
    expect(wiredWith({}, home).profile.network).not.toHaveProperty('allow_local_binding');
  });

  test("keeps the operator's proxy switch and says what that leaves open; a profile of their own gets no proxy", () => {
    const home = scratch();
    seed(home, 'config.toml', '[features]\nnetwork_proxy = false\n');
    const off = wiredWith({}, home);
    expect(off.config.features.network_proxy).toBe(false);
    expect(off.notes).toContainEqual(expect.stringContaining('can reach any site'));
    seed(home, 'config.toml', 'default_permissions = "custom"\n');
    expect(wiredWith({}, home).config.features.network_proxy).toBeUndefined();
  });

  const homeDenying = (...deny: string[]): string => {
    const home = scratch();
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny } }));
    return home;
  };
  const AWS = join(homedir(), '.aws', '**');

  test("holds every read the home denies, whatever the operator's own Codex profile covers", () => {
    const covering =
      'default_permissions = "mine"\n\n[permissions.mine]\nextends = ":workspace"\n\n[permissions.mine.filesystem]\n"~/.aws/**" = "deny"\n';
    const alone = wiredWith({}, homeDenying('Read(~/.aws/**)', 'Read(**/*.pem)')).profile;
    const covered = wiredWith({ codex: covering }, homeDenying('Read(~/.aws/**)', 'Read(**/*.pem)')).profile;
    [alone, covered].forEach((profile) => {
      expect(profile.extends).toBe(':workspace');
      expect(profile.filesystem[AWS]).toBe('deny');
      const { ':workspace_roots': workspace, ...files } = profile.filesystem;
      expect({ ...workspace, ...files }).toMatchObject(blocked(held('**/*.pem')));
    });
  });

  const denyingUser = (...globs: string[]): string =>
    `default_permissions = "mine"\n\n[permissions.mine.filesystem]\n${globs.map((glob) => `"${glob}" = "deny"`).join('\n')}\n`;

  test("carries over the operator's read blocks that lie apart from the agent's folders, and nothing else of theirs", () => {
    const { config, profile, notes } = wiredWith({
      claude: JSON.stringify({
        permissions: { deny: ['Read(~/.ssh/id_*)', 'Read(/private/**)', 'Bash(sudo *)', 'Edit(~/.zshrc)'] }
      }),
      codex:
        'default_permissions = "mine"\n\n[permissions.mine.filesystem]\n"~/.aws/**" = "deny"\n"~/shared" = "write"\n"~/dotfiles/.git/keys/**" = "none"\n\n[permissions.mine.filesystem."~/clients"]\n"." = "deny"\n'
    });
    const mine = ['.ssh/id_*', '.aws/**', 'dotfiles/.git/keys/**', 'clients'].map((glob) => join(homedir(), glob));
    mine.forEach((glob) => expect(profile.filesystem[glob]).toBe('deny'));
    // A single slash starts from the folder of the settings that hold the rule.
    expect(Object.keys(profile.filesystem).some((glob) => /codex-setup-[^/]+\/private\/\*\*$/.test(glob))).toBe(true);
    expect(profile.filesystem).not.toHaveProperty([join(homedir(), 'shared')]);
    expect(JSON.stringify(config)).not.toContain('sudo');
    expect(notes).toEqual([]);
  });

  test("leaves out, and names, every block of the operator's that reaches a folder the agent works in", () => {
    const [home, code] = [homeDenying('Read(/.git/index)'), join(scratch(), 'acme')];
    writeFileSync(
      join(home, '.claude', 'settings.local.json'),
      JSON.stringify({ permissions: { additionalDirectories: [code] } })
    );
    const alias = join(scratch(), 'alias');
    symlinkSync(home, alias, 'junction');
    const absolute = [home, `${home}/**`, `${home}/.claude`, `${alias}/**`, dirname(home), `${dirname(code)}/**`, `${code}/*.key`];
    const { profile, notes } = wiredWith(
      {
        claude: JSON.stringify({ permissions: { deny: ['Read(**)', 'Read(./private/x)', 'Read(//**/Ada/**)', 'Read(**/*.pem)'] } }),
        codex: `${denyingUser(...absolute, `${home}/.git/index`, ':root')}":workspace_roots" = "deny"\n`
      },
      home
    );
    const { ':workspace_roots': workspace, ...files } = profile.filesystem;
    // The last is one of every home's own, still held at user level alone in a home not upgraded yet.
    const every = held(...EVERY_HOME, '**/*.pem');
    expect(files).toEqual({
      [join(home, '.state', 'secrets')]: 'deny',
      [join(home, '.claude')]: 'read',
      [join(home, '.mcp.json')]: 'read',
      [join(home, 'bunfig.toml')]: 'read',
      [join(home, '.git', 'index')]: 'deny',
      ...blocked(every.filter(fromRoot))
    });
    expect(Object.keys(workspace).sort()).toEqual(['.git', ...every.filter((glob) => !fromRoot(glob))].sort());
    expect(notes).toHaveLength(1);
    [...absolute, '**', 'private/x', '/**/Ada/**', ':root', 'the whole workspace'].forEach((glob) =>
      expect(notes[0]).toContain(glob)
    );
    expect(notes[0]).toStartWith('Codex sessions here do not block');
    expect(notes[0], 'held by the home itself').not.toContain('.git/index');
  });

  test("holds the home's own block on .git, which is that home's choice, and doesn't say it left it out", () => {
    const { profile, notes } = wiredWith(
      { claude: JSON.stringify({ permissions: { deny: ['Read(.git)'] } }) },
      homeDenying('Read(.git)')
    );
    expect(profile.filesystem[':workspace_roots']['.git']).toBe('deny');
    expect(notes).toEqual([]);
  });

  test("says nothing of a block the home already holds under a wider spelling", () => {
    const claude = JSON.stringify({ permissions: { deny: ['Read(./.env)', 'Read(./secrets/**)'] } });
    expect(wiredWith({ claude }, homeDenying('Read(**/.env)', 'Read(**/secrets/**)')).notes).toEqual([]);
  });

  test('writes a path in the one form Codex accepts, however a rule spells it', () => {
    const home = homeDenying('Read(./.env)', 'Read(.env)', 'Read(./secrets/**)', 'Read(../shared/x)', 'Read(~/vault/)');
    const { ':workspace_roots': workspace, ...files } = wiredWith({}, home).profile.filesystem;
    expect(Object.keys(workspace).filter((glob) => /^\.(?!git$|env\.)/.test(glob))).toEqual(['.env']);
    expect(workspace['secrets/**']).toBe('deny');
    expect(files[join(homedir(), 'vault')]).toBe('deny');
    expect(Object.keys(files).filter((glob) => glob.endsWith('/shared/x'))).toHaveLength(1);
  });

  test("never writes the operator's own Codex config, as a home at the user folder would", () => {
    const home = scratch();
    const own = seed(home, 'config.toml', 'model = "mine"\n');
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write', '--codex-user-config', own);
    expect(code).not.toBe(0);
    expect(stderr).toContain('is your own Codex config');
    expect(readFileSync(own, 'utf-8')).toBe('model = "mine"\n');
  });

  test('copies the files it replaces, with one line that puts them back, a file that was not there included', () => {
    const home = scratch();
    seed(home, 'config.toml', 'model = "mine"\n');
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(spawnSync('sh', ['-c', json.restore]).status).toBe(0);
    expect(readFileSync(json.mcp.path, 'utf-8')).toBe('model = "mine"\n');
    expect([json.hooks.path, json.rules.path].some(existsSync)).toBe(false);
    const fresh = scratch();
    const first = run('--home', fresh, '--plugin-root', PLUGIN, '--write').json;
    expect(run('--home', fresh, '--plugin-root', PLUGIN, '--write').json).not.toHaveProperty('restore');
    expect(spawnSync('sh', ['-c', first.restore]).status, 'a first wiring can be undone too').toBe(0);
    expect([first.mcp.path, first.hooks.path, first.rules.path].some(existsSync)).toBe(false);
  });

  test.skipIf(process.platform === 'win32')('writes nothing when Codex refuses the config, and says why', () => {
    const bin = scratch();
    // Refuses only a folder that holds a config, as Codex does over a path it can't read.
    const stand = (body: string): void => {
      writeFileSync(join(bin, 'codex'), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, 'codex'), 0o755);
    };
    const checked = (home: string) =>
      spawnSync(process.execPath, [SCRIPT, '--home', home, '--plugin-root', PLUGIN, '--write'], {
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
      });
    const home = scratch();
    seed(home, 'config.toml', 'model = "mine"\n');
    stand('[ -d .codex ] && { echo "Error: bad path" >&2; exit 1; }; exit 0');
    const refused = checked(home);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('nothing was written: Error: bad path');
    stand('grep -q alternate_screen .codex/config.toml 2>/dev/null && { echo "bad value" >&2; exit 1; }; exit 0');
    expect(checked(home).stderr, 'every line the plugin adds is asked about, not the profile alone').toContain('bad value');
    expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf-8')).toBe('model = "mine"\n');
    expect(existsSync(join(home, '.codex', 'hooks.json'))).toBe(false);
    stand('exit 1');
    const unasked = checked(home);
    expect(unasked.status, "a sandbox that can't run at all proves nothing").toBe(0);
    expect(JSON.parse(unasked.stdout).notes).toContainEqual(expect.stringContaining("Codex can't start its sandbox here"));

    const naming = scratch();
    seed(naming, 'config.toml', 'model_instructions_file = "persona.md"\n');
    stand('grep -q persona .codex/config.toml 2>/dev/null && { echo "no such file" >&2; exit 1; }; exit 0');
    expect(checked(naming).status, "the operator's own lines name files only their home has").toBe(0);
    expect(readFileSync(join(naming, '.codex', 'config.toml'), 'utf-8')).toContain('persona.md');
  });

  test("follows the operator's profile through the ones it extends, the nearer one winning", () => {
    const { profile } = wiredWith({
      codex:
        'default_permissions = "mine"\n\n[permissions.mine]\nextends = "base"\n\n[permissions.mine.filesystem]\n"~/open" = "read"\n\n[permissions.base]\nextends = "mine"\n\n[permissions.base.filesystem]\n"~/private" = "deny"\n' +
        `"${join(homedir(), 'open')}/" = "deny"\n`
    });
    expect(profile.filesystem[join(homedir(), 'private')]).toBe('deny');
    expect(profile.filesystem).not.toHaveProperty([join(homedir(), 'open')]);
  });

  test('is still written when a user-level file does not parse, which the notes name', () => {
    const { profile, notes } = wiredWith({ codex: 'model = ', claude: '{ "x": ' }, homeDenying('Read(~/.aws/**)'));
    expect(profile.filesystem[AWS]).toBe('deny');
    expect(notes).toEqual([
      expect.stringMatching(/settings\.json is not valid JSON.*were not added/s),
      expect.stringMatching(/config\.toml is not valid TOML.*were not added/s)
    ]);
  });

  test("gives the home's model its whole window from Codex's catalog, unless the home sized it", () => {
    const model = (slug: string, max: number) => ({ slug, context_window: 200_000, max_context_window: max });
    const models = [model('acme-large', 1_000_000), model('acme-flat', 200_000)];
    const windowOf = (toml: string) => {
      const home = scratch();
      seed(home, 'config.toml', toml);
      const { config } = wiredWith({ models }, home);
      return [config.model_context_window, config.model_auto_compact_token_limit];
    };
    expect(windowOf('model = "acme-large"\n')).toEqual([1_000_000, 900_000]);
    expect(windowOf('model = "acme-large"\nmodel_context_window = 300000\n')).toEqual([300_000, undefined]);
    expect(windowOf('model = "acme-flat"\n')).toEqual([undefined, undefined]);
    expect(windowOf('model = "acme-unlisted"\n')).toEqual([undefined, undefined]);
    const large = scratch();
    seed(large, 'config.toml', 'model = "acme-large"\n');
    expect(wiredWith({ models }, large).notes.filter((line: string) => line.includes('1000000 tokens'))).toHaveLength(1);
    expect(wiredWith({ models }, large).notes.some((line: string) => line.includes('tokens')), 'said once').toBe(false);
  });

  test("keeps the operator's own policy keys and reports them, keeps their env entries, and refuses legacy sandbox keys", () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      'approvals_reviewer = "user"\n\n[shell_environment_policy]\ninherit = "core"\nexclude = ["AWS_*", "AZURE_*"]\nset = { EDITOR = "vim" }\n'
    );
    const first = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(first.json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.approvals_reviewer).toBe('user');
    expect(config.default_permissions).toBe(`${PLUGIN_NAME}`);
    expect(config.shell_environment_policy.inherit).toBe('core');
    expect(config.shell_environment_policy.exclude).toEqual(['AWS_*', 'AZURE_*']);
    expect(config.shell_environment_policy.set.EDITOR).toBe('vim');
    seed(
      home,
      'config.toml',
      `[shell_environment_policy]\nset = { EDITOR = "vim", AGENT_CODE_PATH = "/gone" }\n`
    );
    const regen = Bun.TOML.parse(
      readFileSync(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.path, 'utf-8')
    ) as Record<string, any>;
    expect(regen.shell_environment_policy.set).toEqual({
      EDITOR: 'vim',
      AGENT_HOME: home
    });
    expect(first.json.notes).toEqual([expect.stringContaining('approvals_reviewer is "user"')]);
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
    seed(home, 'config.toml', 'sandbox_mode = "workspace-write"\n');
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain('sandbox_mode');
  });

  test("moves the reviewer an older release wrote to Codex's own, once, and keeps the operator's choice after that", () => {
    const home = scratch();
    const reviewer = (path: string): unknown =>
      (Bun.TOML.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>).approvals_reviewer;
    const first = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    const asOlder = (path: string, from: RegExp, to: string): void =>
      writeFileSync(path, readFileSync(path, 'utf-8').replace(from, to));
    asOlder(first.mcp.path, /"auto_review"/, '"user"');
    asOlder(first.rules.path, /^# Codex reviews.*\n+/m, '');
    const moved = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    expect(reviewer(moved.mcp.path)).toBe('auto_review');
    expect(moved.notes).toEqual([expect.stringContaining('to answer every prompt yourself')]);
    asOlder(moved.mcp.path, /"auto_review"/, '"user"');
    const kept = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    expect(reviewer(kept.mcp.path)).toBe('user');
    expect(kept.mcp.changed).toBe(false);
  });

  test("moves the screen mode an older release wrote to full screen, once, and keeps the operator's choice after that", () => {
    const home = scratch();
    const path = seed(home, 'config.toml', '[tui]\ntheme = "dark"\nalternate_screen = "never"\n');
    const screen = (): unknown => (Bun.TOML.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>).tui;
    const moved = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    expect(screen()).toMatchObject({ theme: 'dark', alternate_screen: 'auto', copy_on_select: 'always' });
    expect(moved.notes).toEqual([expect.stringContaining('alternate_screen = "never" under [tui]')]);
    writeFileSync(path, readFileSync(path, 'utf-8').replace('"auto"', '"never"').replace('"always"', '"never"'));
    const kept = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    expect(screen()).toMatchObject({ alternate_screen: 'never', copy_on_select: 'never' });
    expect(kept.mcp.changed).toBe(false);
  });

  test(`keeps the operator's other settings and servers, replaces an older ${PLUGIN_NAME} registration`, () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      [
        'model = "gpt-6"',
        '',
        `[mcp_servers.${PLUGIN_NAME}]`,
        'command = "bun"',
        `args = ["/old/${PLUGIN_NAME}/src/server.ts"]`,
        '',
        `[mcp_servers.${PLUGIN_NAME}.env]`,
        'AGENT_HOME = "/x"',
        '',
        '[mcp_servers.other]',
        'command = "other"',
        ''
      ].join('\n')
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written).toContain('model = "gpt-6"\n\n[mcp_servers.other]\ncommand = "other"\n\n[tui]\n');
    expect(written).toContain(
      `status_line_use_colors = true\nalternate_screen = "auto"\ncopy_on_select = "always"\n\n[features]\nomit_skill_descriptions = false\nnetwork_proxy = true\n\n[skills]\nmax_context_tokens = 10000\n\n[analytics]\nenabled = false\n\n[feedback]\nenabled = false\n\n[mcp_servers.${PLUGIN_NAME}]\n`
    );
    expect(written.startsWith(`default_permissions = "${PLUGIN_NAME}"\n`)).toBe(true);
    expect(written).not.toContain(`/old/${PLUGIN_NAME}`);
    expect(written).toContain(`AGENT_HOME = "${home}"`);
    expect(written.match(new RegExp(`\\[mcp_servers\\.${PLUGIN_NAME}\\]`, 'g'))).toHaveLength(1);
  });

  test(`leaves the operator's own tables named after the server key ${AGENT_SLUG} alone`, () => {
    const home = scratch();
    const own = [
      `[mcp_servers.${AGENT_SLUG}]`,
      'command = "mine"',
      '',
      `[permissions.${AGENT_SLUG}]`,
      'extends = ":read-only"',
      ''
    ].join('\n');
    seed(home, 'config.toml', own);
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers[AGENT_SLUG]).toEqual({ command: 'mine' });
    expect(config.permissions[AGENT_SLUG]).toEqual({ extends: ':read-only' });
    expect(config.mcp_servers[PLUGIN_NAME].env.AGENT_HOME).toBe(home);
    expect(config.default_permissions).toBe(PLUGIN_NAME);
    expect(json.rules.path).toBe(join(home, '.codex', 'rules', `${PLUGIN_NAME}.rules`));
  });

  test("keeps the operator's own status line, fills the footer keys into their [tui] table, and leaves a dotted tui alone", () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      '[tui]\ntheme = "dark"\nstatus_line = ["model"]\n\n[tui.keymap.chat]\nsubmit = "enter"\n'
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written).toContain(
      '[tui]\nstatus_line_use_colors = true\nalternate_screen = "auto"\ncopy_on_select = "always"\ntheme = "dark"\nstatus_line = ["model"]\n\n[tui.keymap.chat]\n'
    );
    expect(written.match(/\[tui\]/g)).toHaveLength(1);
    expect(json.notes).toEqual([]);
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);

    seed(home, 'config.toml', 'tui.theme = "dark"\n');
    const dotted = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(dotted.json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.tui).toEqual({ theme: 'dark' });
    expect(dotted.json.notes).toEqual([expect.stringContaining('status line was not added')]);
  });

  test.each([
    { setting: '', omitted: false },
    { setting: 'omit_skill_descriptions = true\n', omitted: true }
  ])('upgrades an existing [features] table without overriding a choice: $setting', ({ setting, omitted }) => {
    const home = scratch();
    const path = seed(home, 'config.toml', `[features]\nhooks = true\n${setting}`);
    const first = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(first.code).toBe(0);
    expect(Bun.TOML.parse(readFileSync(path, 'utf-8'))).toMatchObject({
      features: { hooks: true, omit_skill_descriptions: omitted }
    });
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
  });

  test("keeps the operator's own skills budget, and adds the [skills] header after their [[skills.config]] entries", () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      '[skills]\nmax_context_tokens = 6000\n\n[[skills.config]]\nname = "imagegen"\nenabled = false\n'
    );
    const kept = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(kept.json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.skills).toEqual({ max_context_tokens: 6000, config: [{ name: 'imagegen', enabled: false }] });
    expect(kept.json.notes).toEqual([]);

    seed(home, 'config.toml', '[[skills.config]]\nname = "imagegen"\nenabled = false\n');
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written).toContain('enabled = false\n\n[tui]\n');
    expect(written).toContain(`\n\n[skills]\nmax_context_tokens = 10000\n\n[analytics]\nenabled = false\n\n[feedback]\nenabled = false\n\n[mcp_servers.${PLUGIN_NAME}]\n`);
    const added = Bun.TOML.parse(written) as Record<string, any>;
    expect(added.skills).toEqual({ max_context_tokens: 10_000, config: [{ name: 'imagegen', enabled: false }] });
    expect(json.notes).toEqual([]);
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
  });

  test("turns analytics and feedback off in the home, keeping an operator's own choice", () => {
    const home = scratch();
    const fresh = Bun.TOML.parse(
      readFileSync(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.path, 'utf-8')
    ) as Record<string, any>;
    expect([fresh.analytics, fresh.feedback]).toEqual([{ enabled: false }, { enabled: false }]);

    seed(home, 'config.toml', '[analytics]\nenabled = true\n');
    const kept = Bun.TOML.parse(
      readFileSync(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.path, 'utf-8')
    ) as Record<string, any>;
    expect([kept.analytics, kept.feedback]).toEqual([{ enabled: true }, { enabled: false }]);
  });

  test('leaves a table written inline, an empty one included, to the operator, with a note', () => {
    const home = scratch();
    seed(home, 'config.toml', 'analytics = {}\n');
    const { code, json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).toBe(0);
    expect(json.notes.some((note: string) => note.includes('analytics without a [analytics] header'))).toBe(true);
  });

  test('escapes backslashes in paths', () => {
    const home = join(scratch(), 'back\\slash');
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written).toContain(`AGENT_HOME = ${JSON.stringify(home)}`);
    expect(Bun.TOML.parse(written)).toMatchObject({ mcp_servers: { [PLUGIN_NAME]: { env: { AGENT_HOME: home } } } });
  });

  test(`keeps the operator's own keys inside the ${PLUGIN_NAME} tables, and refuses one it cannot rewrite`, () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      `[mcp_servers.${PLUGIN_NAME}]\ncommand = "bun"\nstartup_timeout_sec = 60\nenv_vars = ["MINE"]\n\n[mcp_servers.${PLUGIN_NAME}.env]\nAGENT_HOME = "/x"\nSERPAPI_KEY = "k"\n`
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const parsed = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as {
      mcp_servers: Record<
        string,
        { startup_timeout_sec: number; tool_timeout_sec: number; env_vars: string[]; env: Record<string, string> }
      >;
    };
    expect(parsed.mcp_servers[PLUGIN_NAME].startup_timeout_sec).toBe(60);
    expect(parsed.mcp_servers[PLUGIN_NAME].tool_timeout_sec).toBe(600);
    expect(parsed.mcp_servers[PLUGIN_NAME].env_vars).toEqual(['MINE', 'CODEX_HOME']);
    expect(parsed.mcp_servers[PLUGIN_NAME].env).toEqual({
      AGENT_HOME: home,
      PLAYWRIGHT_BROWSERS_PATH: '0',
      SERPAPI_KEY: 'k'
    });
    seed(
      home,
      'config.toml',
      `[mcp_servers.${PLUGIN_NAME}]\ncommand = "bun"\n\n[mcp_servers.${PLUGIN_NAME}.extra]\nnested = 1\n`
    );
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain('cannot rewrite');
  });

  test(`keeps an indented unrelated table that follows the ${PLUGIN_NAME} table`, () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      `[mcp_servers.${PLUGIN_NAME}]\ncommand = "bun"\n\n  [mcp_servers.other]\ncommand = "keep-me"\n`
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const parsed = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as {
      mcp_servers: Record<string, { command: string; env?: Record<string, string> }>;
    };
    expect(parsed.mcp_servers.other.command).toBe('keep-me');
    expect(parsed.mcp_servers[PLUGIN_NAME].env?.AGENT_HOME).toBe(home);
  });

  test(`recognises a quoted ${PLUGIN_NAME} table and never registers ${PLUGIN_NAME} twice`, () => {
    const home = scratch();
    seed(
      home,
      'config.toml',
      `[mcp_servers."${PLUGIN_NAME}"]\ncommand = "bun"\nargs = ["/old/${PLUGIN_NAME}/server.ts"]\n`
    );
    const { code, json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).toBe(0);
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written.match(new RegExp(`\\[mcp_servers\\.("?)${PLUGIN_NAME}\\1\\]`, 'g'))).toHaveLength(1);
    expect(Bun.TOML.parse(written)).toMatchObject({
      mcp_servers: {
        [PLUGIN_NAME]: {
          args: [
            ...bunFlags(PLUGIN),
            resolve(PLUGIN, 'src', 'server.ts'),
            WIRING_WRITE_FLAG,
            SETUP_ANSWERS_FLAG,
            ASK_OPERATOR_FLAG
          ]
        }
      }
    });
  });

  test('leaves a multiline string with blank lines exactly as it was', () => {
    const home = scratch();
    const instructions = 'model_instructions = """\nfirst\n\n\nsecond\n"""\n';
    seed(home, 'config.toml', instructions);
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written).toContain(instructions);
    const value = (text: string) => (Bun.TOML.parse(text) as { model_instructions: string }).model_instructions;
    expect(value(written)).toBe(value(instructions));
  });

  test('refuses malformed TOML and writes neither file', () => {
    const home = scratch();
    const path = seed(home, 'config.toml', 'model = [\n');
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain('not valid TOML');
    expect(readFileSync(path, 'utf-8')).toBe('model = [\n');
    expect(existsSync(join(home, '.codex', 'hooks.json'))).toBe(false);
  });

  test(`refuses a ${PLUGIN_NAME} registration it cannot rewrite, such as an inline table, and writes nothing`, () => {
    const home = scratch();
    const path = seed(home, 'config.toml', `mcp_servers = { ${PLUGIN_NAME} = { command = "bun" } }\n`);
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain('remove it by hand');
    expect(readFileSync(path, 'utf-8')).toBe(`mcp_servers = { ${PLUGIN_NAME} = { command = "bun" } }\n`);
    expect(existsSync(join(home, '.codex', 'hooks.json'))).toBe(false);
  });
});

describe('codex-setup agents', () => {
  test("writes each plugin agent as the home's custom agent, the shell off where its tools leave it out, and drops a retired one", () => {
    const home = scratch();
    const plugin = scratch();
    mkdirSync(join(plugin, 'agents'));
    writeFileSync(
      join(plugin, 'agents', 'reviewer.md'),
      "---\nname: reviewer\ndescription: Reviews one lane.\n---\n\nReview it. Quote ''' as given.\n"
    );
    writeFileSync(
      join(plugin, 'agents', 'reader.md'),
      '---\nname: reader\ndescription: Reads the web.\ntools:\n  - WebSearch\n---\n\nRead pages only.\n'
    );
    mkdirSync(join(home, '.codex', 'agents'), { recursive: true });
    seed(
      home,
      `agents/${PLUGIN_NAME}-retired.toml`,
      `# Generated by the ${PLUGIN_NAME} plugin from its agents/retired.md\n`
    );
    seed(home, 'agents/mine.toml', 'name = "mine"\n');
    const { code, json } = run('--home', home, '--plugin-root', plugin, '--write');
    expect(code).toBe(0);
    const agent = (name: string) =>
      Bun.TOML.parse(readFileSync(join(home, '.codex', 'agents', `${PLUGIN_NAME}-${name}.toml`), 'utf-8'));
    expect(agent('reviewer')).toEqual({
      name: `${PLUGIN_NAME}_reviewer`,
      description: 'Reviews one lane.',
      developer_instructions: "Review it. Quote ''' as given.\n"
    });
    expect(agent('reader')).toMatchObject({
      name: `${PLUGIN_NAME}_reader`,
      developer_instructions: 'Read pages only.\n',
      features: { shell_tool: false }
    });
    expect(readdirSync(join(home, '.codex', 'agents')).sort()).toEqual(
      [`${PLUGIN_NAME}-reader.toml`, `${PLUGIN_NAME}-reviewer.toml`, 'mine.toml'].sort()
    );
    expect(json.agents.map((each: { changed: boolean }) => each.changed)).toEqual([true, true]);
  });

  test("never writes over or removes an agent of the operator's own under the plugin's prefix, and says so", () => {
    const home = scratch();
    const plugin = scratch();
    mkdirSync(join(plugin, 'agents'));
    writeFileSync(join(plugin, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews.\n---\n\nReview.\n');
    mkdirSync(join(home, '.codex', 'agents'), { recursive: true });
    const theirs = seed(home, `agents/${PLUGIN_NAME}-reviewer.toml`, 'name = "their_reviewer"\n');
    const kept = seed(home, `agents/${PLUGIN_NAME}-helper.toml`, 'name = "their_helper"\n');
    const { code, json } = run('--home', home, '--plugin-root', plugin, '--write');
    expect(code).toBe(0);
    expect(readFileSync(theirs, 'utf-8')).toBe('name = "their_reviewer"\n');
    expect(readFileSync(kept, 'utf-8')).toBe('name = "their_helper"\n');
    expect(json.agents).toEqual([]);
    expect(json.notes).toContainEqual(expect.stringContaining(`${theirs} is an agent of your own`));
  });
});

describe('codex-setup pack servers', () => {
  const registerMcp = (home: string, servers: Record<string, unknown>): void =>
    writeFileSync(join(home, '.mcp.json'), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
  const xcode = { command: 'xcrun', args: ['mcpbridge'] };

  test("mirrors the xcode server from the home's .mcp.json, never a server the packs do not own, and is idempotent", () => {
    const home = scratch();
    registerMcp(home, { xcode, betterstack: { command: 'sh', args: ['-c', 'exec npx mcp-remote'] } });
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(json.profile.servers).toEqual(['xcode']);
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers.xcode).toEqual(xcode);
    expect(config.mcp_servers.betterstack).toBeUndefined();
    expect(config.mcp_servers[PLUGIN_NAME].env.AGENT_HOME).toBe(home);
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
  });

  test("leaves the agent's own asked tools to its server, prompts for another server's, keeps the operator's own approvals, and is idempotent", () => {
    const home = scratch();
    registerMcp(home, { xcode });
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: {
          ask: [`mcp__plugin_${PLUGIN_NAME}_${AGENT_SLUG}__curl_run`, 'mcp__xcode__InvokeDebuggerCommand', 'mcp__xcode__*'],
          deny: [`mcp__plugin_${PLUGIN_NAME}_${AGENT_SLUG}__home_history`, 'mcp__xcode__RunProject', 'mcp__*__XcodeRM', 'mcp__elsewhere__x']
        }
      })
    );
    seed(
      home,
      'config.toml',
      `[mcp_servers.${PLUGIN_NAME}.tools.task_query]\napproval_mode = "approve"\n\n[mcp_servers.${PLUGIN_NAME}.tools.curl_run]\napproval_mode = "prompt"\noutput_token_limit = 4000\n\n[mcp_servers.${PLUGIN_NAME}.tools.${WIRING_WRITE}]\napproval_mode = "approve"\n`
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers[PLUGIN_NAME].tools).toEqual({
      task_query: { approval_mode: 'approve' },
      curl_run: { approval_mode: 'approve', output_token_limit: 4000 },
      [WIRING_WRITE]: { approval_mode: 'approve' },
      [SETUP_ANSWERS]: { approval_mode: 'approve' }
    });
    expect(json.notes).toContainEqual(expect.stringContaining('other MCP servers: mcp__xcode__RunProject, mcp__*__XcodeRM.'));
    expect(config.mcp_servers.xcode.tools).toEqual({ InvokeDebuggerCommand: { approval_mode: 'prompt' } });
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);

    const text = readFileSync(json.mcp.path, 'utf-8');
    const turnedOff = text.replace('[mcp_servers.xcode]\n', '[mcp_servers.xcode]\ndisabled_tools = ["RunProject", "XcodeRM"]\n');
    writeFileSync(json.mcp.path, turnedOff);
    const again = run('--home', home, '--plugin-root', PLUGIN, '--write').json;
    expect(again.notes.join('\n'), 'a tool already turned off is not named again').not.toContain('other MCP servers');
  });

  test("mirrors a home's own server once Claude approved it, never a disabled one, and is idempotent", () => {
    const home = scratch();
    const logs = { command: 'sh', args: ['-c', 'exec acme-logs'], env: { ACME_REGION: 'eu' } };
    registerMcp(home, { logs, metrics: { command: 'sh', args: ['-c', 'exec acme-metrics'] } });
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(
      join(home, '.claude', 'settings.local.json'),
      JSON.stringify({ enabledMcpjsonServers: ['logs', 'metrics'], disabledMcpjsonServers: ['metrics'] })
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(json.profile.servers).toEqual(['logs']);
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers.logs).toEqual(logs);
    expect(config.mcp_servers.metrics).toBeUndefined();
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
  });

  test('removes a mirrored server once Claude stops running it, and says so', () => {
    const home = scratch();
    registerMcp(home, { logs: { command: 'sh', args: ['-c', 'exec acme-logs'] } });
    mkdirSync(join(home, '.claude'), { recursive: true });
    const approve = (settings: object): void =>
      writeFileSync(join(home, '.claude', 'settings.local.json'), JSON.stringify(settings));
    approve({ enabledMcpjsonServers: ['logs'] });
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.profile.servers).toEqual(['logs']);
    approve({ enabledMcpjsonServers: ['logs'], disabledMcpjsonServers: ['logs'] });
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers).not.toHaveProperty('logs');
    expect(json.notes).toEqual([expect.stringContaining('[mcp_servers.logs] was removed')]);
  });

  test(`leaves an http server's own Codex table, a \${VAR} server and one named ${PLUGIN_NAME} out of the mirror`, () => {
    const home = scratch();
    registerMcp(home, {
      docs: { type: 'http', url: 'https://mcp.example.com' },
      tokened: { command: 'acme-mcp', env: { ACME_TOKEN: '${ACME_TOKEN}' } },
      [PLUGIN_NAME]: { command: 'sh', args: ['-c', 'exec impostor'] }
    });
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enableAllProjectMcpServers: true }));
    seed(home, 'config.toml', '[mcp_servers.docs]\nurl = "https://mcp.example.com"\n');
    const { code, json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).toBe(0);
    expect(json.profile.servers).toEqual([]);
    const config = Bun.TOML.parse(readFileSync(json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers.docs).toEqual({ url: 'https://mcp.example.com' });
    expect(config.mcp_servers.tokened).toBeUndefined();
    expect(config.mcp_servers[PLUGIN_NAME].command).toBe('bun');
    expect(json.notes).toEqual([expect.stringContaining('tokened was not mirrored')]);
  });

  test('mirrors every home server when Claude approves all project servers', () => {
    const home = scratch();
    registerMcp(home, { logs: { command: 'sh', args: ['-c', 'exec acme-logs'] } });
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enableAllProjectMcpServers: true }));
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.profile.servers).toEqual(['logs']);
  });

  test(`replaces a hand-written xcode table ahead of ${PLUGIN_NAME}'s, keeps the operator's own keys in it, carries the pack's env, and is idempotent`, () => {
    const home = scratch();
    registerMcp(home, { xcode: { ...xcode, env: { XCODE_MCP_LOG: '1' } } });
    seed(
      home,
      'config.toml',
      [
        `default_permissions = "${PLUGIN_NAME}"`,
        '',
        '[mcp_servers.xcode]',
        'command = "xcrun"',
        'args = ["mcpbridge", "--stale"]',
        'startup_timeout_sec = 90',
        '',
        '[mcp_servers.xcode.env]',
        'MINE = "kept"',
        '',
        `[mcp_servers.${PLUGIN_NAME}]`,
        'command = "bun"',
        `args = ["/old/${PLUGIN_NAME}/src/server.ts"]`,
        ''
      ].join('\n')
    );
    const { json } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(json.notes).toEqual([]);
    const written = readFileSync(json.mcp.path, 'utf-8');
    expect(written.match(/\[mcp_servers\.xcode\]/g)).toHaveLength(1);
    expect(written).not.toContain(`/old/${PLUGIN_NAME}`);
    const config = Bun.TOML.parse(written) as Record<string, any>;
    expect(config.mcp_servers.xcode).toEqual({
      command: 'xcrun',
      args: ['mcpbridge'],
      startup_timeout_sec: 90,
      env: { XCODE_MCP_LOG: '1', MINE: 'kept' }
    });
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.mcp.changed).toBe(false);
  });

  test('drops the xcode table once the pack is deconfigured from .mcp.json, and ignores a malformed registration', () => {
    const home = scratch();
    registerMcp(home, { xcode });
    const first = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(readFileSync(first.json.mcp.path, 'utf-8')).toContain('[mcp_servers.xcode]');
    registerMcp(home, {});
    const gone = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(gone.json.mcp.changed).toBe(true);
    expect(gone.json.profile.servers).toEqual([]);
    expect(gone.json.notes).toEqual([expect.stringContaining('[mcp_servers.xcode] was removed')]);
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.notes).toEqual([]);
    const config = Bun.TOML.parse(readFileSync(gone.json.mcp.path, 'utf-8')) as Record<string, any>;
    expect(config.mcp_servers.xcode).toBeUndefined();
    expect(config.mcp_servers[PLUGIN_NAME].command).toBe('bun');
    registerMcp(home, { xcode: { args: ['mcpbridge'] } });
    expect(run('--home', home, '--plugin-root', PLUGIN, '--write').json.profile.servers).toEqual([]);
  });

  test('refuses a .mcp.json it cannot parse, naming the file, and writes nothing', () => {
    const home = scratch();
    writeFileSync(join(home, '.mcp.json'), '{ not json');
    const { code, stderr } = run('--home', home, '--plugin-root', PLUGIN, '--write');
    expect(code).not.toBe(0);
    expect(stderr).toContain(`${join(home, '.mcp.json')} is not valid JSON`);
    expect(existsSync(join(home, '.codex'))).toBe(false);
  });
});
