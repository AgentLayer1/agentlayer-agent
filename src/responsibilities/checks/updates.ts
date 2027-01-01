import { FOLDERS, PLUGIN_VERSION } from '@/config';
import type { ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { installNow, latestRelease, upstreamOf, type Install } from '@/upgrade/install';
import { getUpgradeStatus } from '@/upgrade/status';
import { compareSemver } from '@/upgrade/version';
import type { CheckResult } from './run';

const UPGRADE = `/${pluginName()}:upgrade`;

// What updating takes, by how the plugin was installed. Every path ends in the upgrade skill, which migrates the home.
const stepsFor = (install: Install, latest: string): string => {
  if (install.kind === 'claude-marketplace') {
    return [
      `This plugin is installed from the ${install.marketplace} marketplace in Claude Code, whose auto-update is off unless someone turned it on.`,
      `1. Run \`claude plugin marketplace update ${install.marketplace}\`, then \`claude plugin update ${pluginName()}@${install.marketplace}\`. If the CLI has no plugin commands, tell me to run \`/plugin marketplace update ${install.marketplace}\` and \`/plugin update ${pluginName()}@${install.marketplace}\` instead.`,
      `2. Tell me to quit, start a new session from this home and run ${UPGRADE}.`,
      `3. Offer to turn on auto-update for ${install.marketplace} in /plugin → Marketplaces, so the next release arrives on its own.`
    ].join('\n');
  }
  if (install.kind === 'codex') {
    return [
      `This plugin is Codex's copy from the ${install.marketplace} marketplace.`,
      `1. Have me run \`codex plugin marketplace upgrade ${install.marketplace}\`, then \`codex plugin add ${pluginName()}@${install.marketplace}\`.`,
      `2. Then a new Codex session from this home, and $${pluginName()}:upgrade there.`
    ].join('\n');
  }
  if (install.kind === 'checkout' && install.fork) {
    return [
      `This plugin runs from a fork at ${install.root}, so updating means bringing upstream's v${latest} into it; its origin is the fork, so the upgrade's own fast-forward never sees upstream. Every session on this machine loads that checkout live, so the merge happens in a worktree beside it and reaches the checkout only once it passes.`,
      `1. In the checkout, check \`git status\` is clean. Add an \`upstream\` remote for https://github.com/${install.upstream}.git if it has none, and \`git fetch upstream --tags\`.`,
      `2. If \`git merge-base --is-ancestor v${latest} HEAD\` succeeds, another home on this checkout already merged it: skip to step 5.`,
      `3. Make a sibling worktree of the checkout's branch with /${pluginName()}:setup-worktree, and there merge \`v${latest}\` as a merge commit (never a rebase or a reset), resolving any conflict with me. Run the repo's gate there (\`bun run typecheck && bun test\`) and show me its pass and fail counts.`,
      `4. With the gate passing, fast-forward the checkout's branch to the worktree's (\`git merge --ff-only\`), then remove the worktree. Pushing to the fork is mine to do.`,
      `5. Tell me to quit, start a new session from this home and run ${UPGRADE}.`
    ].join('\n');
  }
  if (install.kind === 'checkout') {
    return `This plugin runs from a clone of ${install.upstream} at ${install.root}. Run ${UPGRADE}: it fast-forwards a clean main to the release, then migrates this home; restart the session when it says to.`;
  }
  return `Find how this plugin is installed here (its folder is ${FOLDERS.ROOT}), bring it to v${latest}, then run ${UPGRADE}.`;
};

/** The card for a release newer than the running plugin, its Start worded for how the plugin is installed here. */
export const releaseCard = (install: Install, latest: string): ProposalInput => ({
  source: `release:v${latest}`,
  title: `${pluginName()} v${latest} is out`,
  trigger: `This home runs v${PLUGIN_VERSION}`,
  quote: '',
  detail: `A new release of the plugin, with its changes listed in its CHANGELOG. Start walks you through updating it the way it's installed here, then the upgrade brings this home level with it.`,
  reach: 'Walks you through the update; asks before each change, and pushes nothing.',
  estimate: '15m',
  due: '',
  folder: FOLDERS.HOME,
  prompt: [
    `${pluginName()} v${latest} is out, and this home runs v${PLUGIN_VERSION}. Walk me through updating it, one step at a time.`,
    stepsFor(install, latest),
    `Before step 1, tell me in a few lines what v${latest} changes, from the CHANGELOG once it's on disk or the release on GitHub.`
  ].join('\n\n')
});

const upgradeCard = (target: string): ProposalInput => ({
  source: `upgrade:v${target}`,
  title: `Upgrade this home to v${target}`,
  trigger: 'The plugin is newer than this home',
  quote: '',
  detail:
    'The plugin was updated, but this home still has the files and settings of an older release. The upgrade migrates it, asking before it touches anything you may have changed.',
  reach: 'Runs the upgrade, which backs up what it changes and asks before anything personal.',
  estimate: '5m',
  due: '',
  folder: FOLDERS.HOME,
  prompt: UPGRADE
});

/**
 * A card when upstream has tagged a release newer than the running plugin, worded for how it is installed here; else a
 * card when this home lags the plugin it runs. GitHub out of reach keeps whatever card waits.
 */
export const checkUpdates = async (): Promise<CheckResult> => {
  const upstream = upstreamOf();
  const latest = upstream ? await latestRelease(upstream).catch(() => undefined) : null;
  if (latest === undefined) {
    return { note: "couldn't reach GitHub to see the latest release", post: [], looked: false };
  }
  const status = getUpgradeStatus();
  // One Codex has already fetched needs the upgrade alone.
  if (upstream && latest && compareSemver(latest, status.target) > 0) {
    return {
      note: `v${latest} is out; this home runs v${PLUGIN_VERSION}`,
      post: [releaseCard(await installNow(upstream), latest)],
      looked: true
    };
  }
  if (status.state === 'pending') {
    return {
      note: `the plugin is v${status.target}, this home ${status.baseline ?? 'untracked'}`,
      post: [upgradeCard(status.target)],
      looked: true
    };
  }
  return { note: `on v${PLUGIN_VERSION}${latest ? ', the latest' : ''}`, post: [], looked: true };
};
