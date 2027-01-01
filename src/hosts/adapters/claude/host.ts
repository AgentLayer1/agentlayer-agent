import { FILES, homeLauncher, SUBSCRIPTION_MARKER } from '@/config';
import { claudeProtocol } from '@/hosts/adapters/claude/protocol';
import type { HostAdapter } from '@/hosts/contract';
import { SKILL_PREFIX } from '@/hosts/dialect';
import { readMergedSettings } from '@/home/settings-scope';
import { env } from '@/shared/env';
import { isRecord } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * A home with its own Claude subscription file, in a session that didn't start with it, bills the default login.
 */
export const subscriptionIssue = (hasSubscription: boolean, marker: string | undefined): string | null =>
  hasSubscription && marker !== '1'
    ? 'started with "claude" instead of "agent", so it bills your default login. /exit, then run "agent".'
    : null;

export const claudeHost = {
  name: 'claude',
  title: 'Claude Code',
  column: 'Claude',
  capabilities: {
    manual: { level: 'yes' },
    context: { level: 'yes' },
    banner: { level: 'yes' },
    capture: { level: 'yes' },
    guard: { level: 'yes' },
    rules: { level: 'yes' },
    tools: { level: 'yes' },
    skills: { level: 'yes' },
    agents: { level: 'yes' },
    ask: { level: 'yes' },
    setup: { level: 'yes' },
    mods: { level: 'yes' },
    radar: { level: 'yes' },
    live: { level: 'yes' },
    statusline: { level: 'yes' },
    team: { level: 'yes' },
    responsibilities: { level: 'yes' },
    inbox: { level: 'yes' }
  },
  setup: `Install the plugin with /plugin install agentlayer@agentlayer, then run ${SKILL_PREFIX}init`,
  machineIssues: () => [],
  ...claudeProtocol,
  liveFromMod: true,
  launchDir: () => env('CLAUDE_PROJECT_DIR'),
  delivery: { kind: 'import' },
  terminal: () => env('CLAUDE_CODE_ENTRYPOINT') === 'cli',
  captureReply: (result, mode) =>
    result.saved && mode === 'pre-compact'
      ? {
          stdout: JSON.stringify({
            systemMessage: `💾 Saved ${result.turns} turn${result.turns === 1 ? '' : 's'} to ${result.filename}`,
            hookSpecificOutput: { hookEventName: 'PreCompact' }
          }),
          code: 0
        }
      : { code: 0 },
  recordsConversations: false,
  guard: { cdCarries: true, powershellOn: () => false },
  floor: {
    version: '2.1.354',
    why: "the shell guard also checks the Monitor tool's commands and the sandbox holds in a worktree resumed by `claude -p`, on top of a per-agent subscription token read from `--settings` (2.1.312 ignores it in a home's own settings), mods with `/done` autocomplete, Sonnet 5.6 behind the Haiku-tier remap, a home's own window for Opus 5.6, `bashEditDiffEnabled` and `claude plugin eval`",
    update: 'claude update'
  },
  skill: (name) => `${SKILL_PREFIX}${name}`,
  session: { command: homeLauncher, notReady: () => null, takesAnyText: true },
  // Init enables the plugin in the home's Claude settings only when it runs under Claude Code.
  usedBy: (home) => {
    const enabled = readMergedSettings(home).merged.enabledPlugins;
    return (
      isRecord(enabled) && Object.entries(enabled).some(([id, on]) => on === true && id.startsWith(`${pluginName()}@`))
    );
  },
  homeIssues: (home, skill) =>
    existsSync(resolve(home, 'AGENTS.md')) && !existsSync(resolve(home, '.claude', 'CLAUDE.md'))
      ? [
          `\`.claude/CLAUDE.md\` is missing, so Claude Code loads neither the manual nor the identity stack — run \`${skill('upgrade')}\` to write the bridge`
        ]
      : [],
  launchIssue: () => {
    const issue = subscriptionIssue(existsSync(FILES.CLAUDE_SUBSCRIPTION), env(SUBSCRIPTION_MARKER));
    return issue === null
      ? null
      : {
          label: 'Billing',
          banner: issue,
          section: `## ⚠️ Claude subscription\n\nThis agent has its own Claude subscription, but this session ${issue} If the operator did start with "agent", \`.state/secrets/.env.claude.json\` is missing \`"${SUBSCRIPTION_MARKER}": "1"\` in its \`env\`.\n\n**Report this to the operator before anything else**: every turn until they restart bills the wrong account.`
        };
  }
} satisfies HostAdapter;
