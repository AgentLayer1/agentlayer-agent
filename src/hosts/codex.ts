import { claudeProtocol } from '@/hosts/claude-protocol';
import { staticContextFiles } from '@/config';
import { CLAUDE_CODE_ONLY, type HostAdapter } from '@/hosts/contract';
import { PLUGIN_SOURCE_ROOT, pluginName } from '@/shared/naming';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const codexHost = {
  name: 'codex',
  title: 'Codex',
  column: 'Codex',
  capabilities: {
    manual: { level: 'yes' },
    context: { level: 'yes' },
    banner: { level: 'yes' },
    capture: { level: 'yes' },
    guard: { level: 'yes' },
    rules: {
      level: 'partial',
      note: "the home's allowed network domains need Codex's experimental network proxy; until then the rules file is the only outbound gate"
    },
    tools: {
      level: 'partial',
      note: "the agent's own tools run unless the home asks about or denies them: Codex can't allow a skill's tools only while it runs, as Claude Code does"
    },
    skills: { level: 'partial', note: 'Codex runs its own copy, which lags the plugin until it is re-added' },
    agents: {
      level: 'no',
      note: "a Codex plugin can't ship agents (openai/codex#18988), so each plugin agent runs as Codex's own subagent: its tool list and its isolation from the home's manual don't apply, and its rules travel in its brief"
    },
    ask: {
      level: 'partial',
      note: "outside Plan mode, and for a multi-select question, the agent asks in chat and waits, without Codex's question card"
    },
    setup: { level: 'yes' },
    radar: { level: 'yes' },
    statusline: {
      level: 'partial',
      note: "Codex's own items (model, folder, branch, approval mode, context), not the agent's two lines: those need Codex's experimental status line provider"
    },
    team: {
      level: 'partial',
      note: "a team plugin's browser flows are found through Claude Code's and Antigravity's plugin lists, so a plugin only Codex has lends none"
    },
    ...CLAUDE_CODE_ONLY
  },
  setup: 'Start codex from this home and run $upgrade, which wires the home',
  machineIssues: () => [],
  ...claudeProtocol,
  // Codex drops the banner's leading blank line and prints its first line beside its own `Hook ·` label, so a heading
  // takes that row and the banner's lines start together below it.
  sessionStartReply: (result) =>
    claudeProtocol.sessionStartReply(
      result.systemMessage.trim()
        ? { ...result, systemMessage: `Session context:\n${result.systemMessage.replace(/^\n+/, '')}` }
        : result
    ),
  launchDir: () => undefined,
  terminal: () => false,
  captureReply: 'json',
  recordsConversations: false,
  guard: { cdCarries: false, powershellOn: (platform) => platform === 'win32' },
  floor: {
    version: '0.154.0',
    why: 'a running session refreshes plugin tools, skills, and hooks after an upgrade',
    update: 'npm install -g @openai/codex@latest'
  },
  skill: (name) => `$${name}`,
  usedBy: (home) => existsSync(resolve(home, '.codex', 'hooks.json')),
  homeIssues: () => [],
  launchIssue: () => null,
  delivery: {
    kind: 'inject',
    files: staticContextFiles,
    glossaryIn: 'context',
    glossary: {
      pluginRoot: `in one of ${pluginName()}'s skills (its \`<path>\` runs through \`${pluginName()}/<version>/skills/\`), \`${PLUGIN_SOURCE_ROOT}\`, the checkout this session's hooks and MCP server run from, since that \`<path>\` is Codex's cached copy and can be an older version; in another plugin's skill, two folders above its SKILL.md`,
      skillDir: `in one of ${pluginName()}'s skills, \`${join(PLUGIN_SOURCE_ROOT, 'skills', '<skill>')}\` with the skill's name for \`<skill>\`; in another plugin's skill, the folder holding its SKILL.md`,
      toolPrefix: `\`mcp__${pluginName()}__<tool>\`, the same tool on this host's ${pluginName()} MCP server`,
      askUser:
        "in Plan mode, `request_user_input`, which returns the answer as its result, so carry on; otherwise, and for a multi-select question, ask in chat (the question, then numbered options with the recommended one first), then end your turn and wait for the answer. Not `request_user_input_async`: Codex dismisses its card when your turn's final message renders",
      subagent:
        "this host's subagent tool if it offers one (`spawn_agent`); otherwise do each part yourself, one after another, to the same output contract",
      reviewAgent: "Codex's default subagent type",
      researchAgent: "Codex's default subagent type",
      unsavedAsk: 'offer follow-ups as `$ask <question>` lines; a chat reply is saved',
      skill: '`$<name>`, the same skill run the way this host runs one',
      webSearch: "this host's web search, or the agent's `web_search` tool",
      webFetch: "this host's page fetch, or `curl`",
      wiringWrite: "a write with this host's own file tools"
    }
  }
} satisfies HostAdapter;
