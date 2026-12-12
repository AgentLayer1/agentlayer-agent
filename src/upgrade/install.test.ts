import { describe, expect, test } from 'bun:test';
import { installOf, newestRelease, type InstallFacts } from './install';

const FACTS: InstallFacts = {
  root: '/Users/ada/Developer/agentlayer-agent',
  claudeDir: '/Users/ada/.claude',
  codexDir: '/Users/ada/.codex',
  upstream: 'AgentLayer1/agentlayer-agent',
  hasGit: true,
  origin: 'AgentLayer1/agentlayer-agent'
};

describe('how the plugin was installed', () => {
  test("a Claude Code marketplace's cache, named by its marketplace", () => {
    expect(
      installOf({ ...FACTS, root: '/Users/ada/.claude/plugins/cache/agentlayer/agentlayer/1.4.0', hasGit: false })
    ).toEqual({
      kind: 'claude-marketplace',
      marketplace: 'agentlayer'
    });
  });

  test("Codex's cache, named by its marketplace", () => {
    expect(
      installOf({ ...FACTS, root: '/Users/ada/.codex/plugins/cache/agentlayer-dev/agentlayer/1.4.0', hasGit: false })
    ).toEqual({
      kind: 'codex',
      marketplace: 'agentlayer-dev'
    });
  });

  test('a clone of upstream, whatever the case of its origin, is no fork', () => {
    expect(installOf({ ...FACTS, origin: 'agentlayer1/AgentLayer-Agent' })).toMatchObject({
      kind: 'checkout',
      fork: false
    });
  });

  test("a checkout whose origin is someone else's, or none, is a fork that merges upstream", () => {
    expect(installOf({ ...FACTS, origin: 'ada/agentlayer-agent' })).toMatchObject({
      kind: 'checkout',
      fork: true,
      upstream: 'AgentLayer1/agentlayer-agent'
    });
    expect(installOf({ ...FACTS, origin: null })).toMatchObject({ kind: 'checkout', fork: true });
  });

  test('a folder that is neither a cache nor a checkout is unknown, and a sibling of the cache is no cache', () => {
    expect(installOf({ ...FACTS, hasGit: false })).toEqual({ kind: 'unknown' });
    expect(installOf({ ...FACTS, root: '/Users/ada/.claude/plugins/cache-old/agentlayer', hasGit: false })).toEqual({
      kind: 'unknown'
    });
  });
});

describe('the newest release', () => {
  test('is the highest vX.Y.Z tag, by number, ignoring anything else', () => {
    const lines = [
      'a1\trefs/tags/v1.9.0',
      'b2\trefs/tags/v1.10.0',
      'c3\trefs/tags/v1.10.0-rc1',
      'd4\trefs/tags/not-a-release',
      ''
    ].join('\n');
    expect(newestRelease(lines)).toBe('1.10.0');
    expect(newestRelease('')).toBeNull();
  });
});
