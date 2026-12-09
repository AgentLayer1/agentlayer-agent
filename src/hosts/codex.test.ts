import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

describe("Codex's hook payloads", () => {
  const rollout = (name: string, source: unknown): string => {
    const path = join(SCRATCH, `rollout-${name}.jsonl`);
    writeFileSync(path, `${JSON.stringify({ type: 'session_meta', payload: { id: name, source } })}\n{}\n`);
    return path;
  };
  const originOf = (transcriptPath: string): string =>
    codexHost.readPayload(JSON.stringify({ session_id: 'acme', transcript_path: transcriptPath, cwd: SCRATCH })).origin;

  test("a subagent's rollout, spawned or Codex's guardian review, makes the call the subagent's", () => {
    expect(originOf(rollout('spawned', { subagent: { thread_spawn: { parent_thread_id: 'p', depth: 1 } } }))).toBe(
      'child'
    );
    expect(originOf(rollout('guardian', { subagent: { other: 'guardian' } }))).toBe('child');
  });

  test("the operator's own thread, or a rollout that can't be read, stays the operator's", () => {
    expect(originOf(rollout('cli', 'cli'))).toBe('user');
    expect(originOf(rollout('vscode', 'vscode'))).toBe('user');
    expect(originOf(join(SCRATCH, 'missing.jsonl'))).toBe('user');
  });
});

describe("Codex's glossary", () => {
  test('names a plugin agent by its custom agent only once the wiring has written it into the home', () => {
    const home = join(SCRATCH, 'Glossary');
    mkdirSync(join(home, '.codex', 'agents'), { recursive: true });
    const preload = process.env.AGENT_HOME;
    process.env.AGENT_HOME = home;
    try {
      const { glossary } = codexHost.delivery;
      expect(glossary.reviewAgent).toBe("Codex's default subagent type");
      writeFileSync(join(home, '.codex', 'agents', `${pluginName()}-pr-reviewer.toml`), '');
      expect(glossary.reviewAgent).toBe(`the \`${pluginName()}_pr_reviewer\` custom agent`);
      expect(glossary.researchAgent).toBe("Codex's default subagent type");
    } finally {
      if (preload === undefined) {
        delete process.env.AGENT_HOME;
      } else {
        process.env.AGENT_HOME = preload;
      }
    }
  });
});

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

  test('a home wired through a link to itself has none', () => {
    const home = join(SCRATCH, 'Linked');
    symlinkSync(home, join(SCRATCH, 'Linked-alias'));
    homeWiredFor('Linked', join(SCRATCH, 'Linked-alias'));
    expect(codexHost.homeIssues(home, skill)).toEqual([]);
  });
});
