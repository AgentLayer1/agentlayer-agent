import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { AGENT_SLUG, CONTEXT, FILES, FOLDERS, PLUGIN_VERSION, staticContextFiles, TIMEZONE } from '@/config';
import { CLI_FILE, HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';
import { manualOverflow, sessionStart } from '@/hooks/session-start';
import { antigravityHost } from '@/hosts/adapters/antigravity/host';
import { codexHost } from '@/hosts/adapters/codex/host';
import type { HostAdapter } from '@/hosts/contract';
import { DIALECT, renderGlossary, SKILL_PREFIX } from '@/hosts/dialect';
import { recordOutcome } from '@/notices/ledger';
import { ANSI, stripAnsi } from '@/shared/ansi';
import { stampSync } from '@/shared/cadence';
import { localISO, shiftDate, todayDate } from '@/shared/date';
import { statusLineSetting } from '@/statusline/setting';

/**
 * Run `fn` against a throwaway home built by `setup`, `AGENT_HOME` restored after.
 */
const withHome = async <T>(setup: (home: string) => void, fn: () => Promise<T>): Promise<T> => {
  const home = mkdtempSync(resolve(tmpdir(), 'session-start-test-'));
  setup(home);
  const priorHome = process.env.AGENT_HOME;
  process.env.AGENT_HOME = home;
  try {
    return await fn();
  } finally {
    if (priorHome === undefined) delete process.env.AGENT_HOME;
    else process.env.AGENT_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  }
};

describe('sessionStart', () => {
  test('an empty directory is pre-init and points at init', async () => {
    const result = await withHome(
      () => {},
      () => sessionStart()
    );
    expect(result.systemMessage).toContain(':init');
    expect(result.error).toBeUndefined();
  });

  test('SOUL.md without the data dir is stranded, and never suggests init', async () => {
    // The destructive case: a brain restored without its data dir, or a session
    // launched in a sibling agent's home. Init's re-run path offers to overwrite
    // SOUL.md / IDENTITY.md / USER.md / the manual, so steering there loses the
    // operator's agent instead of repairing it.
    const result = await withHome(
      (home) => writeFileSync(resolve(home, 'SOUL.md'), '# Soul'),
      () => sessionStart()
    );
    expect(result.systemMessage).toContain('Do NOT run init');
    expect(result.systemMessage).toContain(RUNTIME_DIR);
    expect(result.additionalContext).toContain("another agent's home");
    expect(result.hasIssues).toBe(true);
    expect(result.error).toBeUndefined();
  });

  const markedHome = (home: string, files: Record<string, string>): void => {
    mkdirSync(resolve(home, RUNTIME_DIR), { recursive: true });
    writeFileSync(resolve(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
    mkdirSync(resolve(home, '.claude'), { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(resolve(home, rel)), { recursive: true });
      writeFileSync(resolve(home, rel), content);
    }
  };

  test('a migrated home with the bridge in place raises no layout warning', async () => {
    const result = await withHome(
      (home) =>
        markedHome(home, { 'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n', '.claude/CLAUDE.md': '@../AGENTS.md\n' }),
      () => sessionStart()
    );
    expect(result.additionalContext).not.toContain('Operating manual layout');
  });

  test('the banner says how much loads every session, and flags a home over the budget', async () => {
    const bridged = { '.claude/CLAUDE.md': '@../AGENTS.md\n' };
    const light = await withHome(
      (home) => markedHome(home, { ...bridged, 'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n' }),
      () => sessionStart()
    );
    expect(light.systemMessage).toMatch(/Context: +\d+\.\dKB of home files and \d+\.\dKB added today:/);
    expect(light.systemMessage).not.toContain('over the');

    const heavy = await withHome(
      (home) =>
        markedHome(home, {
          ...bridged,
          'AGENTS.md': `# AGENTS.md\n\n## Memory Routing\n${'x'.repeat(CONTEXT.ALWAYS_LOADED_BUDGET)}`
        }),
      () => sessionStart()
    );
    expect(heavy.systemMessage, "the budget is the agent's to keep, so the banner only gives the size").not.toContain(
      'over the'
    );
  });

  test('AGENTS.md without the bridge is flagged every session', async () => {
    const result = await withHome(
      (home) => markedHome(home, { 'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n' }),
      () => sessionStart()
    );
    expect(result.hasIssues).toBe(true);
    expect(result.additionalContext).toContain('Operating manual layout');
    expect(result.additionalContext).toContain('is missing, so Claude Code loads neither');
  });

  test("a missing bridge is reported in the session host's own skill syntax", async () => {
    const claudeWired = JSON.stringify({ enabledPlugins: { [`${pluginName()}@acme`]: true } });
    const result = await withHome(
      (home) =>
        markedHome(home, { 'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n', '.claude/settings.json': claudeWired }),
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).toContain('run `$agentlayer:upgrade` to write the bridge');
    expect(result.additionalContext).not.toContain(`${SKILL_PREFIX}upgrade`);
  });

  test("a home Claude Code isn't wired for raises no bridge warning in another host's session", async () => {
    const result = await withHome(
      (home) => markedHome(home, { 'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n' }),
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).not.toContain('Operating manual layout');
  });

  test("a project's own root CLAUDE.md beside AGENTS.md is not a double load", async () => {
    const result = await withHome(
      (home) =>
        markedHome(home, {
          'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n',
          '.claude/CLAUDE.md': '@../AGENTS.md\n',
          'CLAUDE.md': '# My project rules\n'
        }),
      () => sessionStart()
    );
    expect(result.additionalContext).not.toContain('Operating manual layout');
  });

  const staleCli = `/cache/${pluginName()}/0.0.1/src/cli.ts`;
  const staleStatusLine = JSON.stringify({ statusLine: statusLineSetting(staleCli) });

  test('a stale status line on a current home is flagged, since upgrade is the only pointer to the fix', async () => {
    const result = await withHome(
      (home) =>
        markedHome(home, {
          [`${RUNTIME_DIR}/version.json`]: JSON.stringify({ plugin: pluginName(), templateVersion: PLUGIN_VERSION }),
          '.claude/settings.json': staleStatusLine
        }),
      () => sessionStart()
    );
    expect(result.systemMessage).toContain('status line');
    expect(result.systemMessage).not.toContain('Upgrade:');
    expect(result.additionalContext).toContain(staleCli);
  });

  test('a stale status line stays quiet while an upgrade is due, which re-points it', async () => {
    const result = await withHome(
      (home) =>
        markedHome(home, {
          [`${RUNTIME_DIR}/version.json`]: JSON.stringify({ plugin: pluginName(), templateVersion: '0.0.1' }),
          '.claude/settings.json': staleStatusLine
        }),
      () => sessionStart()
    );
    expect(result.systemMessage).toContain('Upgrade:');
    expect(result.systemMessage).toMatch(/Agent: .* · v0\.0\.1$/m);
    expect(result.systemMessage).not.toContain('status line');
    expect(result.additionalContext).not.toContain(staleCli);
  });

  test('codex protocol: the payload carries the identity files with file markers and the dynamic lane', async () => {
    const first = await withHome(
      (home) =>
        markedHome(home, {
          'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n',
          '.claude/CLAUDE.md': '@../AGENTS.md\n',
          'SOUL.md': '# Soul\n\nSharp, a little spicy.\n',
          'IDENTITY.md': '# Identity\n\n## Who\n\n- **Name:** Scout\n',
          'USER.md': '# About Ada\n'
        }),
      () => sessionStart({ host: codexHost })
    );
    expect(first.additionalContext).toContain(`${AGENT_SLUG} static context · harness: codex`);
    expect(first.additionalContext).toContain('<!-- file: SOUL.md -->');
    expect(first.additionalContext).toContain('Sharp, a little spicy.');
    expect(first.additionalContext).toContain('<!-- file: IDENTITY.md -->');
    expect(first.additionalContext).toContain('<!-- file: USER.md -->');
    expect(first.additionalContext).toContain('<!-- session context (dynamic lane) -->');
    expect(first.additionalContext).not.toContain('AGENTS.md —'); // the manual is Codex-native, never re-sent
  });

  test('a host without imports gets the rules for every file, and the name of each rule for some', async () => {
    const start = (host?: HostAdapter) =>
      withHome(
        (home) =>
          markedHome(home, {
            'AGENTS.md': '# AGENTS.md\n',
            '.claude/rules/always.md': 'Build through the server.\n',
            '.claude/rules/team/swift.md': '---\npaths:\n  - "**/*.swift"\n  - "**/*.h"\n---\n\nUse value types.\n'
          }),
        () => sessionStart(host ? { host } : undefined)
      ).then(({ additionalContext }) => additionalContext);
    for (const context of [await start(codexHost), await start(antigravityHost)]) {
      expect(context).toContain('<!-- file: .claude/rules/always.md -->\nBuild through the server.');
      expect(context).toContain('- .claude/rules/team/swift.md: **/*.swift, **/*.h');
      expect(context).not.toContain('Use value types.');
    }
    expect(await start(), 'Claude Code loads them itself').not.toContain('.claude/rules/');
  });

  test('codex protocol: a file the home denies reading is left out, even where the stack links to it', async () => {
    const result = await withHome(
      (home) => {
        markedHome(home, {
          'AGENTS.md': '# AGENTS.md\n',
          'SOUL.md': '# Soul\n',
          '.claude/settings.json': JSON.stringify({ permissions: { deny: ['Read(**/*.pem)'] } }),
          'server.pem': 'the key'
        });
        symlinkSync('server.pem', resolve(home, 'USER.md'));
      },
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).not.toContain('the key');
    expect(result.additionalContext).toContain('USER.md unreadable');
  });

  test('codex protocol: a rules folder that can’t be listed costs the agent nothing else', async () => {
    const result = await withHome(
      (home) => {
        markedHome(home, { 'SOUL.md': 'I am Nova.\n', '.claude/rules/typescript.md': 'x' });
        symlinkSync('loop', resolve(home, '.claude', 'rules', 'loop'));
      },
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).toContain('I am Nova.');
  });

  test('codex protocol: a knowledge folder that is itself a link is held to the same rules', async () => {
    const outside = mkdtempSync(resolve(tmpdir(), 'session-start-denied-'));
    writeFileSync(resolve(outside, 'index.md'), 'the private index');
    const contextWith = async (deny: string[]): Promise<string> => {
      const result = await withHome(
        (home) => {
          markedHome(home, { 'SOUL.md': '# Soul\n', '.claude/settings.json': JSON.stringify({ permissions: { deny } }) });
          symlinkSync(outside, resolve(home, 'knowledge'));
        },
        () => sessionStart({ host: codexHost })
      );
      return result.additionalContext ?? '';
    };
    const rule = `Read(/${realpathSync(outside)}/**)`;
    const [denied, allowed] = [await contextWith([rule]), await contextWith([])];
    rmSync(outside, { recursive: true, force: true });
    expect(denied).not.toContain('the private index');
    expect(denied).toContain('index.md unreadable');
    expect(allowed, 'a folder nothing denies still loads').toContain('the private index');
  });

  test('codex protocol: an ordinary file the home denies is left out too', async () => {
    const result = await withHome(
      (home) =>
        markedHome(home, {
          'SOUL.md': 'I am Nova.\n',
          'USER.md': 'about Ada\n',
          '.claude/settings.json': JSON.stringify({ permissions: { deny: ['Read(./USER.md)'] } })
        }),
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).toContain('I am Nova.');
    expect(result.additionalContext).not.toContain('about Ada');
  });

  test('codex protocol: settings that don’t parse never cost the agent its identity', async () => {
    const result = await withHome(
      (home) => markedHome(home, { 'AGENTS.md': '# AGENTS.md\n', 'SOUL.md': 'I am Nova.\n', '.claude/settings.json': '{ "permissions": {}, }' }),
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).toContain('I am Nova.');
  });

  test('a busy calendar stays under its own cap, right after the date, and a broken one never stops the session', async () => {
    const today = todayDate();
    const events = Array.from({ length: 60 }, (_unused, index) => ({
      title: `Meeting ${index} ${'about the plan '.repeat(5)}`,
      start: localISO(shiftDate(today, index % 7), '10:00'),
      end: localISO(shiftDate(today, index % 7), '10:30'),
      calendar: 'Work'
    }));
    const file = { v: 1, updatedAt: new Date().toISOString(), from: today, to: shiftDate(today, 30), timeZone: TIMEZONE, pendingInvitations: 3, events };
    const session = async (calendar?: string): Promise<{ context: string; error?: string }> => {
      const result = await withHome(
        (home) =>
          markedHome(home, {
            'AGENTS.md': '# AGENTS.md\n',
            'extensions/skills/briefing.md': 'x',
            'reports/pinned.md': '# Pinned\n\n- [Plan](plans/plan.md)\n',
            'reports/plans/plan.md': 'x',
            ...(calendar === undefined ? {} : { '.state/cache/calendar.json': calendar })
          }),
        () => sessionStart()
      );
      return { context: result.additionalContext ?? '', error: result.error };
    };
    const [without, busy, broken] = [await session(), await session(JSON.stringify(file)), await session('{"v":1,')];

    const sections = busy.context.split('\n\n---\n\n');
    const section = sections.find((part) => part.startsWith('## Calendar')) ?? '';
    expect(section.length).toBeGreaterThan(1_000);
    expect(section.length).toBeLessThanOrEqual(1_500);
    expect(section).toMatch(/…and \d+ more/);
    expect(section).toContain('</untrusted-source>');
    expect(sections.filter((part) => part !== section).join('\n\n---\n\n')).toBe(without.context);
    expect(sections.indexOf(section), 'ahead of everything with no cap of its own, so the cut never opens its wrapper').toBe(1);

    expect(broken.error).toBeUndefined();
    expect(broken.context).toBe(without.context);
  });

  test('a folder of the home that leads out of it is said every session, since nothing is saved there', async () => {
    const outside = mkdtempSync(resolve(tmpdir(), 'session-start-outside-'));
    const result = await withHome(
      (home) => {
        markedHome(home, { 'AGENTS.md': '# AGENTS.md\n' });
        symlinkSync(outside, resolve(home, 'reports'));
      },
      () => sessionStart()
    );
    rmSync(outside, { recursive: true, force: true });
    expect(result.hasIssues).toBe(true);
    expect(result.additionalContext).toContain('A folder of this home leads out of it');
    expect(result.additionalContext).toContain('reports');
  });

  test('antigravity protocol: only the part of the manual past its own 24 KB read is sent', async () => {
    const section = (index: number): string => `## Section ${index}\n\n${'Keep the brain in files. '.repeat(40)}\n`;
    const manual = `# AGENTS.md\n\n${Array.from({ length: 40 }, (_unused, index) => section(index)).join('\n')}`;
    expect(Buffer.byteLength(manual)).toBeGreaterThan(30_000);
    const long = await withHome(
      (home) => markedHome(home, { 'AGENTS.md': manual, 'SOUL.md': '# Soul\n' }),
      () => sessionStart({ host: antigravityHost })
    );
    expect(long.additionalContext).toContain('<!-- file: AGENTS.md, continued:');
    expect(long.additionalContext).toContain('## Section 39');
    expect(long.additionalContext).not.toContain('## Section 0\n');
    expect(long.additionalContext).toContain('<!-- file: SOUL.md -->');
    const short = await withHome(
      (home) => markedHome(home, { 'AGENTS.md': '# AGENTS.md\n\n## Memory Routing\n', 'SOUL.md': '# Soul\n' }),
      () => sessionStart({ host: antigravityHost })
    );
    expect(short.additionalContext).not.toContain('file: AGENTS.md');
    expect(short.additionalContext).toContain('<!-- file: SOUL.md -->');
    const crlf = await withHome(
      (home) => markedHome(home, { 'AGENTS.md': `${'x\r\n'.repeat(8_000)}CRLF_TAIL`, 'SOUL.md': '# Soul\n' }),
      () => sessionStart({ host: antigravityHost })
    );
    expect(crlf.additionalContext).toContain('CRLF_TAIL');
  });

  test("codex protocol: a glossary reads every Claude Code term the skills use, and names skills Codex's way", async () => {
    const result = await withHome(
      (home) => markedHome(home, { 'SOUL.md': '# Soul\n' }),
      () => sessionStart({ host: codexHost })
    );
    const terms = Object.values(DIALECT);
    expect(terms.length).toBeGreaterThan(5);
    terms.forEach((term) => expect(result.additionalContext).toContain(term));
    expect(result.additionalContext).toContain(`mcp__${pluginName()}__<tool>`);
    expect(result.systemMessage).not.toContain(SKILL_PREFIX);
    expect(result.systemMessage).toContain('$agentlayer:sync');
  });

  test('codex protocol: the glossary stays small, since it rides every Codex session start', () => {
    // The checkout's path is this machine's, not the glossary's, so a longer folder (a worktree) never fails the budget.
    const glossary = renderGlossary(codexHost.name, codexHost.delivery.glossary).replaceAll(
      PLUGIN_SOURCE_ROOT,
      '<root>'
    );
    expect(glossary.length).toBeGreaterThan(0);
    expect(glossary.length).toBeLessThan(1_800);
  });

  test('codex protocol: a home not set up yet gets the glossary too, and is told to run $agentlayer:init', async () => {
    const result = await withHome(
      () => {},
      () => sessionStart({ host: codexHost })
    );
    expect(result.systemMessage).toContain('$agentlayer:init');
    expect(result.systemMessage).not.toContain(SKILL_PREFIX);
    expect(result.additionalContext).toContain(DIALECT.askUser);
  });

  test('codex protocol: the banner rides systemMessage, free of ANSI escapes', async () => {
    const result = await withHome(
      (home) => markedHome(home, { 'SOUL.md': '# Soul\n' }),
      () => sessionStart({ host: codexHost })
    );
    expect(result.systemMessage).toContain('Agent:');
    expect(result.systemMessage).toContain('Context');
    expect(result.systemMessage).not.toMatch(/\x1b\[/);
    expect(result.additionalContext).not.toContain('Agent:');
  });

  test('the banner’s Agent line leads with the agent’s own emoji, or the robot without one', async () => {
    const banner = (identity: Record<string, string>) =>
      withHome(
        (home) => markedHome(home, { 'SOUL.md': '# Soul\n', ...identity }),
        () => sessionStart({ host: codexHost })
      ).then((result) => result.systemMessage);
    expect(await banner({ 'IDENTITY.md': '# Identity\n\n- **Name:** Scout\n- **Emoji:** 🦉\n' })).toContain(
      '  🦉 Agent:     Scout'
    );
    expect(await banner({})).toContain('  🤖 Agent:');
  });

  test('the Codex stack is exactly what the Claude bridge template imports after the manual', () => {
    const template = readFileSync(resolve(import.meta.dir, '..', '..', 'templates', 'CLAUDE.md'), 'utf-8');
    const imported = template
      .split('\n')
      .filter((line) => line.startsWith('@') && !line.endsWith('/AGENTS.md'))
      .map((line) =>
        line
          .slice(1)
          .replace(/^\.\.\//, `${FOLDERS.HOME}/`)
      )
      .map((path) => resolve(path));
    expect(staticContextFiles().map((path) => resolve(path))).toEqual(imported);
  });

  test('codex protocol: a pre-init directory gets the setup hint', async () => {
    const hint = await withHome(
      () => {},
      () => sessionStart({ host: codexHost })
    );
    expect(hint.systemMessage).toContain('init');
    expect(hint.systemMessage).not.toMatch(/\x1b\[/);
    expect(hint.additionalContext).toContain('init');
  });

  test('the home marker alone marks the home, with no SOUL.md needed', async () => {
    const result = await withHome(
      (home) => {
        mkdirSync(resolve(home, RUNTIME_DIR), { recursive: true });
        writeFileSync(
          resolve(home, RUNTIME_DIR, HOME_MARKER_FILES[0]),
          `${JSON.stringify({ plugin: pluginName() })}\n`
        );
      },
      () => sessionStart()
    );
    // Post-init path: a real banner, and none of the two setup messages.
    expect(result.systemMessage).not.toContain('Do NOT run init');
    expect(result.systemMessage).not.toContain('Not set up yet');
    expect(result.error).toBeUndefined();
  });
  test('home history: a deleted .git link is restored and the lane says so', async () => {
    const gitDir = mkdtempSync(resolve(tmpdir(), 'session-start-history-')) + '.git';
    const git = (home: string, ...args: string[]) =>
      execFileSync('git', ['-C', home, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    try {
      const result = await withHome(
        (home) => {
          markedHome(home, {
            '.claude/settings.local.json': JSON.stringify({ env: { AGENT_HOME_GIT_DIR: gitDir } })
          });
          mkdirSync(resolve(home, 'knowledge'));
          writeFileSync(resolve(home, 'knowledge', 'index.md'), '# Index\n');
          git(home, 'init', '-q', '-b', 'main', '--separate-git-dir', gitDir);
          git(home, 'config', 'agent.home', realpathSync(home));
          git(
            home,
            '-c',
            'user.name=Ada',
            '-c',
            'user.email=ada@localhost',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'one'
          );
          rmSync(resolve(home, '.git'));
        },
        async () => ({ start: await sessionStart(), pointer: readFileSync(resolve(FOLDERS.HOME, '.git'), 'utf-8') })
      );
      expect(result.pointer).toBe(`gitdir: ${gitDir}\n`);
      expect(result.start.systemMessage).toContain('link restored');
    } finally {
      rmSync(gitDir, { recursive: true, force: true });
    }
  });

  test('home history: a home without history shows it as off, not broken', async () => {
    const result = await withHome(
      (home) => {
        markedHome(home, {});
        mkdirSync(resolve(home, 'knowledge'));
      },
      () => sessionStart()
    );
    expect(result.systemMessage).toMatch(/○ history .*off · run /);
  });

  const cadence = `${RUNTIME_DIR}/cadence.json`;

  test('welcome: a pending flag from init surfaces the welcome early in the context', async () => {
    const result = await withHome(
      (home) => markedHome(home, { [cadence]: '{ "welcome": "pending" }' }),
      () => sessionStart()
    );
    expect(result.systemMessage).toContain('👋 Welcome:');
    expect(result.additionalContext).toContain('## First Session Since Init');
    expect(result.additionalContext).toContain(resolve(FOLDERS.ROOT, 'skills', 'init', 'references', 'welcome.md'));
    // Right after Today, so the truncation cap (which cuts from the end) never drops it.
    expect(result.additionalContext.split('\n\n---\n\n')[1]).toStartWith('## First Session Since Init');
  });

  test('welcome: a moved home is greeted as moved, with its old folder and move note', async () => {
    const result = await withHome(
      (home) =>
        markedHome(home, {
          [cadence]: '{ "welcome": "pending" }',
          [`${RUNTIME_DIR}/version.json`]: JSON.stringify({
            plugin: pluginName(),
            migratedFrom: {
              plugin: 'old-plugin',
              home: '/Users/ada/Agents/Old',
              name: 'Ada',
              at: '2026-11-14',
              note: 'reports/plans/move.md'
            }
          })
        }),
      () => sessionStart()
    );
    expect(result.systemMessage).toContain('first session since the move');
    expect(result.additionalContext).toContain('## First Session Since the Move');
    expect(result.additionalContext).toContain(
      'copied here from `/Users/ada/Agents/Old` on 2026-11-14, where the agent was Ada'
    );
    expect(result.additionalContext).toContain('from `reports/plans/move.md`');
  });

  test('welcome: Codex gets the same welcome through the shared assembler', async () => {
    const result = await withHome(
      (home) => markedHome(home, { [cadence]: '{ "welcome": "pending" }' }),
      () => sessionStart({ host: codexHost })
    );
    expect(result.additionalContext).toContain('## First Session Since Init');
  });

  test.each([
    ['answered', { [cadence]: '{ "welcome": "2026-01-15", "goals-week": "2026-01-12" }' }],
    ['no cadence file', {}],
    ['malformed cadence file', { [cadence]: '{ welcome: pending' }]
  ])('welcome: %s shows no welcome', async (_label, files) => {
    const result = await withHome(
      (home) => markedHome(home, files),
      () => sessionStart()
    );
    expect(result.error).toBeUndefined();
    expect(result.systemMessage).not.toContain('Welcome:');
    expect(result.additionalContext).not.toContain('First Session Since Init');
  });

  const syncedDaysAgo = (days: number) => ({
    // Noon, N calendar days back: the notice counts calendar days, which a clock change or midnight would shift.
    [cadence]: JSON.stringify({ sync: localISO(shiftDate(todayDate(), -days), '12:00') })
  });

  test.each([
    ['a stale sync', syncedDaysAgo(4), 'Brain 4 days behind'],
    ['no sync on record', {}, 'Brain never synced']
  ])('sync: %s nudges a sync in the banner', async (_label, files, title) => {
    const result = await withHome(
      (home) => markedHome(home, files),
      () => sessionStart()
    );
    expect(stripAnsi(result.systemMessage)).toContain(`⟳  Sync:      ${title} · run /${pluginName()}:sync`);
    expect(result.additionalContext).not.toContain('Sync:');
  });

  test('sync: the banner is colored only when asked, and Codex never is', async () => {
    const files = syncedDaysAgo(9);
    const colored = await withHome(
      (home) => markedHome(home, files),
      () => sessionStart({ color: true })
    );
    const plain = await withHome(
      (home) => markedHome(home, files),
      () => sessionStart()
    );
    const codex = await withHome(
      (home) => markedHome(home, files),
      () => sessionStart({ host: codexHost })
    );
    expect(colored.systemMessage).toContain(`${ANSI.bold}${ANSI.red}⟳`);
    expect(plain.systemMessage).toContain('⟳  Sync:      Brain 9 days behind');
    expect(plain.systemMessage).not.toContain('\x1b[');
    expect(codex.systemMessage).toContain('⟳  Sync:      Brain 9 days behind');
    expect(codex.systemMessage).not.toContain('\x1b[');
  });

  const rowStamp = (version: string, date = todayDate()) => ({
    [`${RUNTIME_DIR}/ledger/notices.json`]: JSON.stringify({ streaks: {}, snoozedThrough: {}, row: { version, date } })
  });

  const hookBanner = (entrypoint: string, files: Record<string, string>) =>
    withHome(
      (home) => markedHome(home, files),
      async () => {
        const home = process.env.AGENT_HOME ?? '';
        const out = execFileSync(
          process.execPath,
          [resolve(FOLDERS.ROOT, CLI_FILE), 'session-start', '--hook-protocol=claude', `--home=${home}`],
          {
            cwd: home,
            env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: entrypoint },
            stdio: ['ignore', 'pipe', 'ignore']
          }
        );
        return String(JSON.parse(out.toString()).systemMessage);
      }
    );

  test.each([
    ['the terminal before the row has proven it draws', 'cli', {}, 9, 'Brain 9 days behind', true],
    ['the terminal once the row draws on this version', 'cli', rowStamp(PLUGIN_VERSION), 9, null, true],
    ['the terminal keeps a hint the row leaves out', 'cli', rowStamp(PLUGIN_VERSION), 4, 'Brain 4 days behind', true],
    ['the terminal after an update the row has not drawn on', 'cli', rowStamp('0.0.1'), 9, 'Brain 9 days behind', true],
    [
      'the terminal when the row last drew over a week ago',
      'cli',
      rowStamp(PLUGIN_VERSION, '2020-01-01'),
      9,
      'Brain 9 days behind',
      true
    ],
    ['another Claude surface, plain', 'claude-vscode', rowStamp(PLUGIN_VERSION), 9, 'Brain 9 days behind', false]
  ])('sync: %s', async (_label, entrypoint, stamp, age, title, isColored) => {
    const banner = await hookBanner(entrypoint, { ...syncedDaysAgo(age), ...stamp });
    const line = stripAnsi(banner)
      .split('\n')
      .find((text) => text.includes('Sync:'));
    expect(line ?? null).toEqual(title === null ? null : expect.stringContaining(title));
    const raw = (label: string): string => banner.split('\n').find((text) => stripAnsi(text).includes(label)) ?? '';
    expect(raw('Sync:').includes('\x1b[')).toBe(isColored && title !== null);
    expect(raw('Agent:').includes('\x1b[')).toBe(isColored);
  });

  test('sync: a snooze from any surface hides the banner line for the day', async () => {
    const result = await withHome(
      (home) => markedHome(home, syncedDaysAgo(9)),
      async () => {
        recordOutcome('sync', 'snoozed');
        return sessionStart();
      }
    );
    expect(result.systemMessage).not.toContain('Sync:');
  });

  test("sync: a stamp clears the nudge and keeps the goals skill's watermarks", async () => {
    const result = await withHome(
      (home) => markedHome(home, { [cadence]: '{ "goals-week": "2026-01-12" }' }),
      async () => {
        stampSync();
        return { start: await sessionStart(), stamps: readFileSync(FILES.CADENCE, 'utf-8') };
      }
    );
    expect(result.start.systemMessage).not.toContain('Sync:');
    expect(JSON.parse(result.stamps)['goals-week']).toBe('2026-01-12');
  });

  test.each([
    ['a sync today', syncedDaysAgo(0)],
    ['a sync two days ago', syncedDaysAgo(2)],
    ['a pending welcome', { [cadence]: '{ "welcome": "pending" }' }]
  ])('sync: %s shows no nudge', async (_label, files) => {
    const result = await withHome(
      (home) => markedHome(home, files),
      () => sessionStart()
    );
    expect(result.systemMessage).not.toContain('Sync:');
  });
});

describe('manualOverflow', () => {
  test('a manual the host reads whole sends nothing', () => {
    expect(manualOverflow('# AGENTS.md\n\nshort\n', 24_000)).toBe('');
  });

  test('the rest starts on a line a little before the cut, so nothing past it is lost', () => {
    const lines = Array.from({ length: 1_000 }, (_unused, index) => `line ${index} ${'x'.repeat(40)}`);
    const text = `${lines.join('\n')}\n`;
    const rest = manualOverflow(text, 24_000);
    const start = Buffer.byteLength(text) - Buffer.byteLength(rest);
    expect(rest.length).toBeGreaterThan(0);
    expect(start).toBeLessThan(24_000);
    expect(start).toBeGreaterThan(20_000);
    expect(text.endsWith(rest)).toBe(true);
    expect(rest.startsWith('line ')).toBe(true);
  });

  test('a CRLF manual is cut by its bytes on disk, and the part sent reads as LF', () => {
    const manual = `${'x\r\n'.repeat(8_000)}TAIL\r\n`;
    expect(Buffer.byteLength(manual)).toBeGreaterThan(24_000);
    expect(Buffer.byteLength(manual.replaceAll('\r\n', '\n'))).toBeLessThan(24_000);
    const rest = manualOverflow(manual, 24_000);
    expect(rest.endsWith('TAIL\n')).toBe(true);
    expect(rest).not.toContain('\r');
  });
});
