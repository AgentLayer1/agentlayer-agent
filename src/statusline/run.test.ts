import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AGENT_SLUG, liveStateDirOf } from '@/config';
import { readLive } from '@/live/live';
import { pluginName } from '@/shared/naming';
import { statusLineSetting } from '@/statusline/setting';

const CLI = resolve(import.meta.dir, '..', 'cli.ts');
const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'statusline-run-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, '');
const run = (input: string, cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [CLI, 'statusline', ...args], { input, cwd, encoding: 'utf-8' });

describe(`${AGENT_SLUG} statusline`, () => {
  test('renders the footer from stdin outside any agent home, with the branch of the payload directory', () => {
    const repo = scratch();
    spawnSync('git', ['init', '-q', '-b', 'feature/x'], { cwd: repo });
    const proc = run(
      JSON.stringify({
        model: { display_name: 'Opus' },
        workspace: { current_dir: repo, project_dir: repo },
        cost: { total_cost_usd: 0.5, total_duration_ms: 60_000 },
        context_window: { used_percentage: 10 }
      }),
      scratch()
    );
    expect(proc.status).toBe(0);
    expect(plain(proc.stdout)).toBe(
      `🤖 Opus │ 📁 ${resolve(repo).split('/').at(-1)} │ 🌿 feature/x\n\n█⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿ 10% │ $0.50 ($30.00/hr) │ ⏱ 1m 0s`
    );
  });

  test('leads with the emoji of the launch directory IDENTITY.md', () => {
    const home = scratch();
    writeFileSync(join(home, 'IDENTITY.md'), '# Identity\n\n- **Name:** Scout\n- **Emoji:** 🔭\n');
    const proc = run(
      JSON.stringify({ model: { display_name: 'Opus' }, workspace: { current_dir: home, project_dir: home } }),
      home
    );
    expect(plain(proc.stdout)).toStartWith('🔭 Opus');
  });

  test("paints with the light palette when the project's Claude Code theme is light", () => {
    const project = scratch();
    mkdirSync(join(project, '.claude'));
    writeFileSync(join(project, '.claude', 'settings.local.json'), JSON.stringify({ theme: 'light' }));
    const proc = run(
      JSON.stringify({ model: { display_name: 'Opus' }, workspace: { current_dir: project, project_dir: project } }),
      project
    );
    expect(proc.stdout).toContain('\x1b[39mOpus');
  });

  test("reads the home's heartbeat view for its segment, and a missing or broken view costs nothing", () => {
    const home = scratch();
    const input = JSON.stringify({ model: { display_name: 'Opus' }, workspace: { current_dir: home, project_dir: home } });
    expect(plain(run(input, home).stdout).split('\n')[0], 'no view').toEndWith(home.split('/').at(-1) ?? '');
    mkdirSync(join(home, '.state', 'cache'), { recursive: true });
    writeFileSync(join(home, '.state', 'cache', 'heartbeat.json'), '{broken');
    const broken = run(input, home);
    expect(broken.status).toBe(0);
    expect(plain(broken.stdout)).not.toContain('heartbeat');
    writeFileSync(
      join(home, '.state', 'cache', 'heartbeat.json'),
      JSON.stringify({ v: 1, tickedAt: new Date(Date.now() - 30_000).toISOString(), runner: null, waiting: ['brain'] })
    );
    expect(plain(run(input, home).stdout).split('\n')[0]).toEndWith('⏸ no runner · 1 waiting');
  });

  test('a payload it cannot read renders nothing and still exits 0', () => {
    const proc = run('{not json', scratch());
    expect(proc.status).toBe(0);
    expect(proc.stdout).toBe('');
  });

  test("Antigravity's approval prompt marks its session in a home as waiting on a permission, and its close clears it", () => {
    const home = scratch();
    mkdirSync(join(home, '.state'));
    writeFileSync(join(home, '.state', 'version.json'), JSON.stringify({ plugin: pluginName() }));
    const outside = scratch();
    const live = liveStateDirOf(home);
    const status = (dir: string, extra: Record<string, unknown>) =>
      run(
        JSON.stringify({ product: 'antigravity', conversation_id: 'c1', workspace: { current_dir: dir, project_dir: dir }, ...extra }),
        dir
      );
    const recorded = () => readLive(new Date(), live).map((session) => [session.host, session.sessionId, session.state]);

    expect(status(home, { agent_state: 'tool_use', tool_confirmation_pending: true }).status).toBe(0);
    expect(recorded()).toEqual([['antigravity', 'c1', 'needs-permission']]);
    status(home, { agent_state: 'working' });
    expect(recorded()).toEqual([['antigravity', 'c1', 'working']]);
    status(home, { agent_state: 'idle' });
    expect(recorded()).toEqual([['antigravity', 'c1', 'working']]);

    status(outside, { tool_confirmation_pending: true });
    expect(existsSync(liveStateDirOf(outside))).toBe(false);
    run(JSON.stringify({ conversation_id: 'c2', tool_confirmation_pending: true, workspace: { current_dir: home, project_dir: home } }), home);
    expect(recorded()).toEqual([['antigravity', 'c1', 'working']]);
  });

  test('Antigravity gets one row, and no cost while it is zero; Claude Code keeps two', () => {
    const dir = scratch();
    const session = {
      model: { display_name: 'Gemini 4 Argon' },
      workspace: { current_dir: dir, project_dir: dir },
      context_window: { used_percentage: 10 }
    };
    const antigravity = plain(run(JSON.stringify({ ...session, product: 'antigravity', cost: { total_usd: 0 } }), dir).stdout);
    expect(antigravity).not.toContain('\n');
    expect(antigravity).toContain('🤖 Gemini 4 Argon │');
    expect(antigravity).toEndWith('10%');
    expect(plain(run(JSON.stringify(session), dir).stdout).split('\n')).toHaveLength(3);
  });

  test("--title prints the conversation's title on one line, and Antigravity before it has one", () => {
    const dir = scratch();
    expect(run(JSON.stringify({ conversation_title: '  Read /etc/hosts\nline count ' }), dir, '--title').stdout).toBe(
      'Read /etc/hosts line count'
    );
    expect(run(JSON.stringify({ conversation_id: 'c1' }), dir, '--title').stdout).toBe('Antigravity');
  });

  test('--setting prints the settings entry that runs this very script', () => {
    const proc = run('', scratch(), '--setting');
    expect(JSON.parse(proc.stdout)).toEqual({ statusLine: { ...statusLineSetting(CLI), refreshInterval: 30 } });
  });
});
