import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexHost } from '@/hosts/codex';
import { pluginName } from '@/shared/naming';

const SCRATCH = mkdtempSync(join(tmpdir(), 'codex-host-'));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const homeWiredFor = (name: string, wiredFor?: string): string => {
  const home = join(SCRATCH, name);
  mkdirSync(join(home, '.codex'), { recursive: true });
  if (wiredFor !== undefined) {
    writeFileSync(
      join(home, '.codex', 'config.toml'),
      `[mcp_servers.${pluginName()}]\ncommand = "bun"\n\n[mcp_servers.${pluginName()}.env]\nAGENT_HOME = ${JSON.stringify(wiredFor)}\n`
    );
  }
  return home;
};

describe("Codex's home issues", () => {
  const skill = (name: string): string => `$${name}`;

  test('a home whose Codex wiring serves another home is told to rewire it', () => {
    const home = homeWiredFor('Copy', join(SCRATCH, 'Original'));
    expect(codexHost.homeIssues(home, skill)).toEqual([expect.stringContaining(join(SCRATCH, 'Original'))]);
    expect(codexHost.homeIssues(home, skill)[0]).toContain('$upgrade');
  });

  test('a home wired for itself, or with no Codex config, has none', () => {
    const home = join(SCRATCH, 'Self');
    homeWiredFor('Self', home);
    expect(codexHost.homeIssues(home, skill)).toEqual([]);
    expect(codexHost.homeIssues(homeWiredFor('Bare'), skill)).toEqual([]);
  });
});
