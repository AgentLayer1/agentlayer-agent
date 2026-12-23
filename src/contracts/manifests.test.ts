import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AGENT_SLUG } from '@/config';
import { claudeHost } from '@/hosts/adapters/claude/host';
import { CODEX_FOOTER } from '@/hosts/adapters/codex/footer';
import { bunFlags, CLI_FILE, PLUGIN_SOURCE_ROOT } from '@/shared/naming';

const ROOT = PLUGIN_SOURCE_ROOT;
const read = (rel: string) => JSON.parse(readFileSync(resolve(ROOT, rel), 'utf-8'));

describe('plugin manifests', () => {
  const claude = read('.claude-plugin/plugin.json');
  const codex = read('.codex-plugin/plugin.json');

  test('the Codex manifest tracks the Claude one: same name, version, description, license', () => {
    for (const field of ['name', 'version', 'description', 'license', 'repository']) {
      expect(codex[field]).toBe(claude[field]);
    }
  });

  test("Claude declares the MCP server and hooks in its manifest; the Codex plugin ships skills and the status line's server (the agent's own server and hooks are per home)", () => {
    expect(codex.skills).toBe('./skills/');
    expect(Object.keys(codex.mcpServers)).toEqual([CODEX_FOOTER.server]);
    // Codex refuses every session, in any folder, when a required server can't start.
    expect(codex.mcpServers[CODEX_FOOTER.server].required).toBeUndefined();
    expect(existsSync(resolve(ROOT, codex.mcpServers[CODEX_FOOTER.server].args[0]))).toBe(true);
    expect(claude.mcpServers[AGENT_SLUG].args).toEqual([
      ...bunFlags('${CLAUDE_PLUGIN_ROOT}'),
      '${CLAUDE_PLUGIN_ROOT}/src/server.ts'
    ]);
    expect(claude.hooks).toBe('./hooks/claude.json');
    expect(existsSync(resolve(ROOT, '.mcp.json'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'hooks', 'hooks.json'))).toBe(false);
    expect(codex.interface.defaultPrompt.length).toBeLessThanOrEqual(3);
  });

  test('the Antigravity plugin tracks the Claude one, and its hooks and server take the home from the session', () => {
    const antigravity = read('.antigravity-plugin/plugin.json');
    for (const field of ['name', 'version', 'description', 'license', 'repository']) {
      expect(antigravity[field]).toBe(claude[field]);
    }
    expect(existsSync(resolve(ROOT, antigravity.logo))).toBe(true);
    const groups: Record<string, ({ command: string } | { hooks: { command: string }[] })[]> =
      read('hooks.json')[claude.name];
    const commands = Object.values(groups)
      .flat()
      .flatMap((item) => ('hooks' in item ? item.hooks : [item]).map((hook) => hook.command));
    expect(commands.length).toBe(3);
    commands.forEach((command) => {
      expect(command).toStartWith(`bun ./${CLI_FILE.replaceAll('\\', '/')} `);
      expect(command).toEndWith(' --hook-protocol=antigravity --home-from-payload');
    });
    expect(read('mcp_config.json').mcpServers[AGENT_SLUG].args).toEqual([
      '${PLUGIN_ROOT}/src/server.ts',
      '--home-from-roots'
    ]);
  });

  test('the Claude Code range the host enforces is the floor upgrade checks', () => {
    const floor = claudeHost.floor.version;
    expect(claude.engines).toEqual({ 'claude-code': `>=${floor}` });
  });

  test('the plugin’s bunfig holds test settings only, since every guarded start reads it', () => {
    expect(Object.keys(Bun.TOML.parse(readFileSync(resolve(ROOT, 'bunfig.toml'), 'utf-8')))).toEqual(['test']);
  });

  test('every hook runs the one CLI file', () => {
    const groups: { hooks: { command: string }[] }[][] = Object.values(read('hooks/claude.json').hooks);
    const commands = groups.flat().flatMap((group) => group.hooks.map((hook) => hook.command));
    expect(commands.length).toBeGreaterThan(3);
    const [config, noEnv] = bunFlags('${CLAUDE_PLUGIN_ROOT}');
    commands.forEach((command) =>
      expect(command).toStartWith(`bun "${config}" ${noEnv} "\${CLAUDE_PLUGIN_ROOT}/${CLI_FILE.replaceAll('\\', '/')}" `)
    );
  });

  test('the setup guides download from this release tag, so a push to main never reaches new users', () => {
    const release = (rel: string, pattern: RegExp) => readFileSync(resolve(ROOT, rel), 'utf-8').match(pattern)?.[1];
    expect(release('install.sh', /^RELEASE="([^"]+)"$/m)).toBe(`v${claude.version}`);
    expect(release('install.ps1', /^\s*\$release = '([^']+)'$/m)).toBe(`v${claude.version}`);
  });

  test('the repo doubles as a Codex marketplace listing this checkout as the plugin', () => {
    const marketplace = read('.agents/plugins/marketplace.json');
    const claudeCatalog = read('.claude-plugin/marketplace.json');
    expect(marketplace.name).toBe(claudeCatalog.name);
    expect(claudeCatalog.plugins).toEqual([expect.objectContaining({ name: claude.name, source: './' })]);
    expect(marketplace.plugins).toEqual([
      expect.objectContaining({ name: claude.name, source: { source: 'local', path: './' } })
    ]);
  });
});
