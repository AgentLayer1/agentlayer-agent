import { claudeProtocol } from '@/hosts/claude-protocol';
import { staticContextFiles } from '@/config';
import { CLAUDE_CODE_ONLY, type HostAdapter } from '@/hosts/contract';
import { isRecord } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName } from '@/shared/naming';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The home the agent's MCP server is registered for in this home's Codex config; undefined when it can't be read. */
const wiredHome = (home: string): string | undefined => {
  try {
    const config: unknown = Bun.TOML.parse(readFileSync(resolve(home, '.codex', 'config.toml'), 'utf-8'));
    const server = isRecord(config) && isRecord(config.mcp_servers) ? config.mcp_servers[pluginName()] : undefined;
    const value = isRecord(server) && isRecord(server.env) ? server.env.AGENT_HOME : undefined;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
};

/** Far more than a rollout's first record holds (about 30 KB, its instructions included). */
const META_BYTES = 256 * 1024;

/**
 * A subagent's rollout, a spawned thread or Codex's guardian review, opens with a session_meta whose source names it
 * one; the operator's own threads name the CLI or the editor.
 */
const isSubagentRollout = (path: string | undefined): boolean => {
  if (!path) {
    return false;
  }
  try {
    const handle = openSync(path, 'r');
    const head = Buffer.alloc(META_BYTES);
    const read = readSync(handle, head, 0, META_BYTES, 0);
    closeSync(handle);
    const record: unknown = JSON.parse(head.subarray(0, read).toString('utf-8').split('\n')[0] ?? '');
    return isRecord(record) && isRecord(record.payload) && isRecord(record.payload.source)
      ? 'subagent' in record.payload.source
      : false;
  } catch {
    return false;
  }
};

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
  // A subagent's hooks carry its own rollout, so the call is the subagent's: no context and no capture of its own.
  readPayload: (raw) => {
    const payload = claudeProtocol.readPayload(raw);
    return isSubagentRollout(payload.transcriptPath) ? { ...payload, origin: 'child' } : payload;
  },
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
    version: '0.175.0',
    why: 'a hook that runs in the background (the turn-end capture), the context limit that saves an overflow to a file, and a running session that refreshes plugin tools, skills, and hooks after an upgrade',
    update: 'npm install -g @openai/codex@latest'
  },
  skill: (name) => `$${name}`,
  usedBy: (home) => existsSync(resolve(home, '.codex', 'hooks.json')),
  homeIssues: (home, skill) => {
    const wiredFor = wiredHome(home);
    return wiredFor === undefined || resolve(wiredFor) === resolve(home)
      ? []
      : [
          `\`.codex/config.toml\` serves the agent from ${wiredFor}, not this home (a copied home keeps the old wiring), so Codex sessions here read and write that home — run \`${skill('upgrade')}\` from Codex in this home to rewire it`
        ];
  },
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
