import { describe, expect, test } from 'bun:test';
import { PLUGIN_VERSION } from '@/config';
import { pluginName } from '@/shared/naming';
import { releaseCard } from './updates';

const UPSTREAM = 'AgentLayer1/agentlayer-agent';

describe("a release's card", () => {
  test('is one per release, naming the version the home runs', () => {
    const card = releaseCard({ kind: 'unknown' }, '9.9.9');
    expect(card).toMatchObject({
      source: 'release:v9.9.9',
      title: `${pluginName()} v9.9.9 is out`,
      trigger: `This home runs v${PLUGIN_VERSION}`
    });
  });

  test('from a Claude Code marketplace, updates the marketplace first, since its clone is stale with auto-update off', () => {
    const { prompt } = releaseCard({ kind: 'claude-marketplace', marketplace: 'agentlayer' }, '9.9.9');
    expect(prompt).toContain('claude plugin marketplace update agentlayer');
    expect(prompt).toContain(`claude plugin update ${pluginName()}@agentlayer`);
    expect(prompt).toContain('auto-update');
    expect(prompt).toContain(`/${pluginName()}:upgrade`);
  });

  test("from Codex's copy, re-adds the plugin and runs the upgrade in a new session", () => {
    const { prompt } = releaseCard({ kind: 'codex', marketplace: 'agentlayer' }, '9.9.9');
    expect(prompt).toContain('codex plugin marketplace upgrade agentlayer');
    expect(prompt).toContain('$agentlayer:upgrade');
  });

  test('from a fork, merges the upstream tag as a merge commit, gates it, and leaves the push to the operator', () => {
    const { prompt } = releaseCard(
      { kind: 'checkout', root: '/src/agentlayer-agent', fork: true, upstream: UPSTREAM },
      '9.9.9'
    );
    expect(prompt).toContain(`https://github.com/${UPSTREAM}.git`);
    expect(prompt).toContain('merge `v9.9.9` as a merge commit');
    expect(prompt).toContain('never a rebase or a reset');
    expect(prompt).toContain('Pushing to the fork is mine');
    expect(prompt, 'a merge another home already made is skipped').toContain('merge-base --is-ancestor v9.9.9 HEAD');
    expect(prompt.indexOf('git fetch upstream --tags'), 'the tag is fetched before it is looked for').toBeLessThan(
      prompt.indexOf('merge-base')
    );
    expect(prompt, 'the live checkout only ever fast-forwards to a merge that passed').toContain('setup-worktree');
    expect(prompt).toContain('--ff-only');
  });

  test("from a clone of upstream, it's the upgrade alone, which fast-forwards the clone", () => {
    const { prompt } = releaseCard(
      { kind: 'checkout', root: '/src/agentlayer-agent', fork: false, upstream: UPSTREAM },
      '9.9.9'
    );
    expect(prompt).toContain(`Run /${pluginName()}:upgrade`);
    expect(prompt).not.toContain('upstream` remote');
  });
});
