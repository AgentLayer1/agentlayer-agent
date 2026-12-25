import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODEX_FOOTER } from '../../../src/hosts/adapters/codex/footer';

const SCRIPT = resolve(import.meta.dir, 'codex-user-config.ts');
const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-user-'));
  dirs.push(dir);
  return dir;
};
const ABSENT = scratch();
const NO_RULES = join(ABSENT, 'no-rules-file');
const NO_CACHE = join(ABSENT, 'no-models-cache');
const run = (...extra: string[]) => {
  const rules = extra.includes('--rules') ? [] : ['--rules', NO_RULES];
  const cache = extra.includes('--models-cache') ? [] : ['--models-cache', NO_CACHE];
  const proc = spawnSync(
    process.execPath,
    [SCRIPT, '--home', '/Users/ada/Agents/Scout', ...extra, ...rules, ...cache],
    {
      encoding: 'utf-8'
    }
  );
  return { code: proc.status, json: proc.stdout.trim() ? JSON.parse(proc.stdout) : null, stderr: proc.stderr };
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('codex-user-config', () => {
  test('an absent user config gets the whole block, with top-level keys before the tables', () => {
    const dir = scratch();
    const { code, json } = run('--config', join(dir, 'none.toml'), '--claude-settings', join(dir, 'none.json'));
    expect(code).toBe(0);
    expect(json.status).toBe('absent');
    expect(
      json.block.startsWith(
        'approval_policy = "on-request"\napprovals_reviewer = "user"\ncheck_for_update_on_startup = true\n\n[analytics]'
      )
    ).toBe(true);
    expect(json.block).toContain('[tui]\nalternate_screen = "never"');
    expect(json.missing.map((m: { key: string }) => m.key)).not.toContain('model_reasoning_effort');
    expect(json.missing.map((m: { key: string }) => m.key)).not.toContain('model_context_window');
    expect(Bun.TOML.parse(json.block)).toMatchObject({ otel: { exporter: 'none', log_user_prompt: false } });
    expect(json.profileBlock).toContain('default_permissions = "everyday"');
    expect(json.profileBlock).toContain('"**/.env.*" = "deny"');
    expect(json.rulesBlock).toBe('');
  });

  test("offers the agent's status line until one is chosen, and leaves the config file alone", () => {
    const dir = scratch();
    const config = join(dir, 'config.toml');
    const offered = (text: string): boolean => {
      writeFileSync(config, text);
      const { json } = run('--config', config, '--claude-settings', join(dir, 'none.json'), '--out', join(dir, 'note.md'));
      expect(readFileSync(config, 'utf-8')).toBe(text);
      const { tui } = Bun.TOML.parse(json.block) as { tui?: { status_line_provider?: unknown } };
      if (tui?.status_line_provider) {
        expect(tui.status_line_provider).toEqual(CODEX_FOOTER);
      }
      return tui?.status_line_provider !== undefined;
    };
    expect(offered('')).toBe(true);
    expect(offered('[tui]\nstatus_line_provider = "default"\n')).toBe(false);
    expect(offered('[tui.status_line_provider]\nserver = "mine"\ntool = "line"\n')).toBe(false);
    expect(offered(`[tui.status_line_provider]\nserver = "${CODEX_FOOTER.server}"\ntool = "${CODEX_FOOTER.tool}"\n`)).toBe(false);
  });

  test('its profile spells every path the way Codex accepts, and names one it cannot hold', () => {
    const dir = scratch();
    const [claude, out] = [join(dir, 'settings.json'), join(dir, 'note.md')];
    writeFileSync(claude, JSON.stringify({ permissions: { deny: ['Read(./private/x)', 'Read(~/vault/)', 'Read(../y)', 'Read(.git/)'] } }));
    const { json } = run('--config', join(dir, 'none.toml'), '--claude-settings', claude, '--out', out);
    const { filesystem } = JSON.parse(JSON.stringify(Bun.TOML.parse(json.profileBlock))).permissions.everyday;
    expect(filesystem[join(homedir(), 'vault')]).toBe('deny');
    expect(filesystem[':workspace_roots']).toMatchObject({ 'private/x': 'deny', '.git': 'deny' });
    expect(json.profileBlock).not.toContain('../y');
    expect(readFileSync(out, 'utf-8')).toContain('Not in it: `../y`');
  });

  test('Claude settings that do not parse are named, and no profile or rules are built from nothing', () => {
    const dir = scratch();
    const [claude, out] = [join(dir, 'settings.json'), join(dir, 'note.md')];
    writeFileSync(claude, '{ "permissions": ');
    const { code, json } = run('--config', join(dir, 'none.toml'), '--claude-settings', claude, '--out', out);
    expect(code).toBe(0);
    expect(json).toMatchObject({ profileBlock: '', rulesBlock: '', claudeProblem: expect.stringContaining(claude) });
    expect(readFileSync(out, 'utf-8')).toContain('**Left out:**');
  });

  test('only differing keys are listed, existing tables are marked, and model settings stay out of the global recommendations', () => {
    const dir = scratch();
    const config = join(dir, 'config.toml');
    writeFileSync(config, '[analytics]\nenabled = false\n\n[tui]\nanimations = false\nalternate_screen = "auto"\n');
    const claude = join(dir, 'settings.json');
    writeFileSync(claude, JSON.stringify({ effortLevel: 'max' }));
    const { json } = run('--config', config, '--claude-settings', claude);
    expect(json.status).toBe('partial');
    const keys = json.missing.map((m: { key: string }) => m.key);
    expect(keys).not.toContain('model');
    expect(keys).not.toContain('model_reasoning_effort');
    expect(keys).toContain('tui.alternate_screen');
    expect(keys).not.toContain('analytics.enabled');
    expect(keys).not.toContain('tui.animations');
    expect(json.block).not.toContain('model_reasoning_effort');
    expect(json.block).toContain('# inside your existing [tui] table:\nalternate_screen = "never"');
    expect(json.block).not.toContain('[tui]\n');
  });

  test("recommends a profile from Claude's user denies and rules from its ask list, only while the user config lacks them", () => {
    const dir = scratch();
    const claude = join(dir, 'settings.json');
    writeFileSync(
      claude,
      JSON.stringify({
        permissions: {
          deny: ['Read(~/.ssh/id_*)', 'Read(**/*.pem)', 'Bash(sudo *)'],
          ask: ['Bash(git push *)', 'Bash(gh pr create:*)', 'mcp__x__y']
        }
      })
    );
    const config = join(dir, 'config.toml');
    writeFileSync(config, '');
    const first = run('--config', config, '--claude-settings', claude);
    expect(first.json.profileBlock).toContain(`"${join(homedir(), '.ssh', 'id_*')}" = "deny"`);
    expect(first.json.profileBlock).toContain('"**/*.pem" = "deny"');
    expect(first.json.profileBlock).not.toContain('sudo');
    expect(first.json.rulesBlock).toContain('pattern = ["git", "push"],');
    expect(first.json.rulesBlock).toContain('pattern = ["gh", "pr", "create"],');
    expect(first.json.rulesBlock).not.toContain('mcp__x__y');
    writeFileSync(config, 'default_permissions = "mine"\n');
    const rules = join(dir, 'default.rules');
    writeFileSync(rules, 'prefix_rule(pattern = ["git", "push"], decision = "prompt")\n');
    const second = run('--config', config, '--claude-settings', claude, '--rules', rules);
    expect(second.json.profileBlock).toBe('');
    expect(second.json.rulesBlock).toBe('');
  });

  test('the context window comes from the model catalog cache: the cap of the configured model, else of the listed model ranked first, only when it beats the default', () => {
    const dir = scratch();
    const cache = join(dir, 'models_cache.json');
    writeFileSync(
      cache,
      JSON.stringify({
        models: [
          { slug: 'hidden', visibility: 'hide', priority: 0, context_window: 100, max_context_window: 900 },
          { slug: 'wide', visibility: 'list', priority: 1, context_window: 272000, max_context_window: 872000 },
          { slug: 'flat', visibility: 'list', priority: 2, context_window: 272000, max_context_window: 272000 }
        ]
      })
    );
    const config = join(dir, 'config.toml');
    writeFileSync(config, '');
    const first = run('--config', config, '--claude-settings', join(dir, 'none.json'), '--models-cache', cache);
    expect(
      first.json.block.startsWith('model_context_window = 872000\nmodel_auto_compact_token_limit = 784800\n')
    ).toBe(true);
    expect(first.json.missing.find((m: { key: string }) => m.key === 'model_context_window').why).toContain('wide');
    writeFileSync(config, 'model = "flat"\n');
    const flat = run('--config', config, '--claude-settings', join(dir, 'none.json'), '--models-cache', cache);
    expect(flat.json.missing.map((m: { key: string }) => m.key)).not.toContain('model_context_window');
    writeFileSync(config, 'model = "wide"\nmodel_context_window = 872000\nmodel_auto_compact_token_limit = 784800\n');
    const set = run('--config', config, '--claude-settings', join(dir, 'none.json'), '--models-cache', cache);
    expect(set.json.missing.map((m: { key: string }) => m.key)).not.toContain('model_context_window');
    expect(set.json.missing.map((m: { key: string }) => m.key)).not.toContain('model_auto_compact_token_limit');
  });

  test('a user config pinned to a past home default is told to replace its model line, sized for the new model', () => {
    const dir = scratch();
    const cache = join(dir, 'models_cache.json');
    writeFileSync(
      cache,
      JSON.stringify({
        models: [
          { slug: 'gpt-6.3-astra', visibility: 'list', priority: 1, context_window: 272000, max_context_window: 900000 },
          { slug: 'gpt-6.2-sol', visibility: 'list', priority: 2, context_window: 500000, max_context_window: 872000 }
        ]
      })
    );
    const config = join(dir, 'config.toml');
    writeFileSync(config, 'model = "gpt-6.2-sol"\nmodel_context_window = 872000\n');
    const retired = run('--config', config, '--claude-settings', join(dir, 'none.json'), '--models-cache', cache);
    expect(retired.json.missing).toContainEqual(expect.objectContaining({ key: 'model', value: 'gpt-6.3-astra' }));
    expect(retired.json.block).toContain('model = "gpt-6.3-astra"   # replaces your model = "gpt-6.2-sol"');
    expect(retired.json.block).toContain('model_context_window = 900000   # replaces your model_context_window = 872000');
    writeFileSync(config, 'model = "gpt-6.2-astra"\n');
    const chosen = run('--config', config, '--claude-settings', join(dir, 'none.json'), '--models-cache', cache);
    expect(chosen.json.missing.map((m: { key: string }) => m.key)).not.toContain('model');
  });

  test("the trust key is the home's resolved path, whatever spelling --home was given", () => {
    const dir = scratch();
    const proc = spawnSync(
      process.execPath,
      [SCRIPT, '--home', '/Users/ada/Agents/Scout/', '--config', join(dir, 'none.toml'), '--claude-settings', join(dir, 'none.json'), '--rules', NO_RULES, '--models-cache', NO_CACHE],
      { encoding: 'utf-8' }
    );
    expect(JSON.parse(proc.stdout).missing.map((m: { key: string }) => m.key)).toContain('projects."/Users/ada/Agents/Scout".trust_level');
  });

  test('the home is recommended as a trusted project, rendered as a quoted table', () => {
    const dir = scratch();
    const { json } = run('--config', join(dir, 'none.toml'), '--claude-settings', join(dir, 'none.json'));
    expect(json.missing.map((m: { key: string }) => m.key)).toContain('projects."/Users/ada/Agents/Scout".trust_level');
    expect(json.block).toContain('[projects."/Users/ada/Agents/Scout"]\ntrust_level = "trusted"');
  });

  test('a user config that does not parse is reported, never a crash', () => {
    const dir = scratch();
    const config = join(dir, 'config.toml');
    writeFileSync(config, 'model = [\n');
    const { code, json } = run('--config', config, '--claude-settings', join(dir, 'none.json'));
    expect(code).toBe(0);
    expect(json.status).toBe('unreadable');
    expect(typeof json.unreadable).toBe('string');
  });

  test('a current config with the profile and rules in place reports nothing to paste, and --out writes the note', () => {
    const dir = scratch();
    const config = join(dir, 'config.toml');
    writeFileSync(
      config,
      'default_permissions = "mine"\napproval_policy = "on-request"\napprovals_reviewer = "user"\ncheck_for_update_on_startup = true\n\n[analytics]\nenabled = false\n\n[feedback]\nenabled = false\n\n[otel]\nexporter = "none"\nmetrics_exporter = "none"\ntrace_exporter = "none"\nlog_user_prompt = false\n\n[tui]\nanimations = false\nalternate_screen = "never"\nstatus_line_provider = "default"\n\n[projects."/Users/ada/Agents/Scout"]\ntrust_level = "trusted"\n'
    );
    const rules = join(dir, 'default.rules');
    writeFileSync(rules, '# mine\n');
    const out = join(dir, 'updates', 'codex-user-config.md');
    const { json } = run(
      '--config',
      config,
      '--claude-settings',
      join(dir, 'none.json'),
      '--rules',
      rules,
      '--out',
      out
    );
    expect(json.status).toBe('current');
    expect(json.missing).toEqual([]);
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(out, 'utf-8')).toContain('Keys: current');
    expect(readFileSync(config, 'utf-8')).not.toContain('auto_review');
  });
});
