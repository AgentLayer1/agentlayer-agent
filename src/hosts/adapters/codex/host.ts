import { AGENT_STARTS, agentCommand } from '@/hosts/adapters/claude/launcher';
import { claudeProtocol } from '@/hosts/adapters/claude/protocol';
import { codexEngine } from '@/hosts/adapters/codex/engine';
import { FOLDERS, staticContextFiles } from '@/config';
import { codexAccountOf, isCodexAccount } from '@/home/codex-account';
import { resultReply, RULES_INJECTED, type HostAdapter } from '@/hosts/contract';
import { isRecord, valueAt } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName, resolveEnv } from '@/shared/naming';
import { existingTarget, samePath } from '@/shared/paths';
import { shellQuoted } from '@/shared/shell-quote';
import { closeSync, existsSync, openSync, readFileSync, readlinkSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * A Codex hook command of the agent's, whichever checkout (quoted or not) it points at.
 */
export const CODEX_HOOK_COMMAND = /src[\\/]cli\.ts["']? (session-(start|capture)|guard) .*--hook-protocol=codex/;

/** The first Codex that draws a plugin's status line without an experimental switch. */
const STATUS_LINE_CODEX = '0.178.0';

/**
 * The operator's Codex folder, with their config, sessions and plugin copies: `CODEX_HOME`, else `~/.codex`. A session on
 * an agent's own account has `CODEX_HOME` on that account's folder, so there it is the folder the account links to.
 */
export const codexDataDir = (): string => {
  const usual = join(homedir(), '.codex');
  const set = resolveEnv('CODEX_HOME');
  if (!set || !isCodexAccount(set)) {
    return set ?? usual;
  }
  try {
    return dirname(readlinkSync(join(set, 'config.toml')));
  } catch {
    return usual;
  }
};

/** What is wrong with a session running from the Codex folder `running` in a home whose own account is `account`. */
export const accountIssue = (home: string, account: string | undefined, running: string): string | null =>
  account === undefined || samePath(existingTarget(running), existingTarget(account))
    ? null
    : `runs on your main Codex account. Unless you are resuming an older session, /quit, then run: cd ${shellQuoted(home)} && agent --codex`;

const homeConfig = (home: string): unknown => {
  try {
    return Bun.TOML.parse(readFileSync(resolve(home, '.codex', 'config.toml'), 'utf-8'));
  } catch {
    return undefined;
  }
};

/** Whether a Codex config holds commands to its profile's sites; the switch is a boolean or a table with `enabled`. */
export const codexProxyEnabled = (config: unknown): boolean => {
  const proxy = valueAt(config, 'features', 'network_proxy');
  return proxy === true || valueAt(proxy, 'enabled') === true;
};

const networkStatus = (home: string): string | undefined => {
  const config = homeConfig(home);
  const profile = valueAt(config, 'default_permissions');
  if (profile !== pluginName()) {
    return typeof profile === 'string' ? `set by your own profile, ${profile}` : undefined;
  }
  if (!codexProxyEnabled(config)) {
    return 'commands can reach any site: network_proxy is off in .codex/config.toml';
  }
  const rules = valueAt(config, 'permissions', profile, 'network', 'domains');
  const allowed = isRecord(rules) ? Object.values(rules).filter((rule) => rule === 'allow').length : 0;
  return `commands are held to the sites the home allows (${allowed})`;
};

/** Far more than a rollout's first record holds (about 30 KB, its instructions included). */
const META_BYTES = 256 * 1024;

/** A rollout's first line, read without the rest of a file that grows with the session. */
const firstLine = (path: string): string => {
  const handle = openSync(path, 'r');
  try {
    const head = Buffer.alloc(META_BYTES);
    const read = readSync(handle, head, 0, META_BYTES, 0);
    const end = head.subarray(0, read).indexOf(10);
    return head.subarray(0, end === -1 ? read : end).toString('utf-8');
  } finally {
    closeSync(handle);
  }
};

/**
 * A thread a subagent runs, a spawned one or Codex's guardian review, from its rollout's session_meta: its source names a
 * subagent, or its thread_source names the parent or says `subagent`. The operator's own name the CLI or the editor.
 */
export const isSubagentThread = (meta: Record<string, unknown>): boolean =>
  (isRecord(meta.source) && 'subagent' in meta.source) ||
  isRecord(meta.thread_source) ||
  meta.thread_source === 'subagent';

/** A rollout that opens with a subagent's session_meta. */
const isSubagentRollout = (path: string | undefined): boolean => {
  if (!path) {
    return false;
  }
  try {
    const record: unknown = JSON.parse(firstLine(path));
    return isRecord(record) && isRecord(record.payload) && isSubagentThread(record.payload);
  } catch {
    return false;
  }
};

/** The name a plugin agent goes by as one of the home's Codex custom agents, which the Codex wiring writes. */
export const codexAgentName = (agent: string, plugin = pluginName()): string => `${plugin}_${agent}`.replace(/-/g, '_');

/** The folder of the home's Codex custom agents, where the wiring writes the plugin's agents. */
export const codexAgentsDir = (home: string): string => resolve(home, '.codex', 'agents');

/** Where the Codex wiring writes a plugin agent as one of the home's custom agents. */
export const codexAgentFile = (home: string, agent: string, plugin = pluginName()): string =>
  resolve(codexAgentsDir(home), `${plugin}-${agent}.toml`);

/** The line every agent file the wiring writes opens with, which tells its own from an operator's. */
export const codexAgentHeader = (plugin = pluginName()): string => `# Generated by the ${plugin} plugin`;

/** An agent file the wiring wrote; an operator's own, even under the plugin's name, is never the plugin's. */
export const ownsCodexAgentFile = (path: string, plugin = pluginName()): boolean => {
  try {
    return readFileSync(path, 'utf-8').startsWith(codexAgentHeader(plugin));
  } catch {
    return false;
  }
};

/** A plugin agent by its custom agent's name once the wiring wrote it into the home, else Codex's default subagent. */
const customAgent = (agent: string): string =>
  ownsCodexAgentFile(codexAgentFile(FOLDERS.HOME, agent))
    ? `the \`${codexAgentName(agent)}\` custom agent`
    : "Codex's default subagent type";

/** Codex knows a plugin's skill by its plugin's name too, and starts none by the short one. */
const codexSkill = (name: string): string => `$${pluginName()}:${name}`;

const isWired = (home: string): boolean => existsSync(resolve(home, '.codex', 'hooks.json'));

export const codexHost = {
  name: 'codex',
  title: 'Codex',
  column: 'Codex',
  capabilities: {
    manual: { level: 'yes' },
    context: RULES_INJECTED,
    banner: { level: 'yes' },
    capture: { level: 'yes' },
    guard: { level: 'yes' },
    rules: {
      level: 'partial',
      note: "Codex's reviewer model, not the operator, answers for the shell commands the home asks about, since Codex takes a rule only a person can answer from managed configs alone; the home's list of sites holds shell commands only, through a proxy Codex calls experimental, and not its web search; on a Mac a shell command can read a key or `.env` file with an unusual name below a work folder's top; and it reads telemetry export (`otel`) from the operator's own config alone"
    },
    tools: {
      level: 'partial',
      note: "the agent's own tools run unless the home asks about or denies them: Codex can't allow a skill's tools only while it runs, as Claude Code does; and a deny on another MCP server's tool holds only once that tool is in the server's `disabled_tools`, which setup says"
    },
    skills: {
      level: 'partial',
      note: 'Codex runs its own copy, which init and upgrade refresh; between upgrades a changed checkout waits for the next one'
    },
    agents: {
      level: 'partial',
      note: "a Codex plugin can't ship agents (openai/codex#18988), so init and upgrade write each one into the home's .codex/agents/: its instructions apply, and its shell is off when its tool list has none, but Codex has no per-agent tool list, and it may read the home's manual"
    },
    ask: {
      level: 'partial',
      note: "outside Plan mode, and for a multi-select question, the agent asks in chat and waits, without Codex's question card"
    },
    setup: { level: 'yes' },
    radar: { level: 'yes' },
    live: {
      level: 'partial',
      note: 'working from its first shell command and idle at each turn end, through hooks it already has; it never says it waits on you or a permission prompt'
    },
    statusline: {
      level: 'partial',
      note: `needs Codex ${STATUS_LINE_CODEX} or later, and shows in every Codex session on the machine: Codex ignores the choice in a home's config, so the operator picks AgentLayer in /statusline once`
    },
    team: { level: 'yes' },
    mods: {
      level: 'no',
      note: "Codex plugins can't add commands, rows or buttons; the dashboard's Mods tab says what stands in for each"
    },
    responsibilities: {
      level: 'partial',
      note: 'the heartbeat runs on Codex from the Mac app or `heartbeat run --engine=codex`, on a ChatGPT plan; it needs a search key for web news and the web scout, and can’t run a job that uses another MCP server'
    },
    inbox: {
      level: 'partial',
      note: 'a question a session left behind becomes a card only for Claude Code sessions, which can be opened again on the answer'
    }
  },
  setup: `Start codex from this home and run ${codexSkill('upgrade')}, which wires the home`,
  machineIssues: () => [],
  networkStatus,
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
  // A Stop hook's reply is read as instructions for the turn, and `{}` is the one that asks for nothing.
  captureReply: (result, mode) => (mode === 'turn-end' ? { stdout: '{}\n', code: 0 } : resultReply(result)),
  recordsConversations: false,
  guard: { cdCarries: false, powershellOn: (platform) => platform === 'win32', rulesReadFirstWords: true },
  floor: {
    version: '0.175.0',
    why: 'a hook that runs in the background (the turn-end capture), the context limit that saves an overflow to a file, and a running session that refreshes plugin tools, skills, and hooks after an upgrade',
    update: 'npm install -g @openai/codex@latest'
  },
  skill: codexSkill,
  usedBy: isWired,
  session: {
    command: (home) => (codexAccountOf(home) ? 'agent --codex' : 'codex'),
    notReady: (home) => {
      if (!isWired(home)) {
        return `This agent isn't set up for Codex yet. Open Codex in its folder and run ${codexSkill('upgrade')}, then try again.`;
      }
      return codexAccountOf(home) && agentCommand(homedir(), AGENT_STARTS.codex).older.length > 0
        ? `Your terminal's agent command can't start Codex yet. Run ${codexSkill('upgrade')}, which gives you the line that updates it.`
        : null;
    },
    // Its terminal runs a first message that starts with `!` as a shell command, outside every sandbox, and starts any
    // skill a `$name` in it names.
    takesAnyText: false
  },
  engine: codexEngine(),
  homeIssues: (home, skill) => {
    const wiredFor = valueAt(homeConfig(home), 'mcp_servers', pluginName(), 'env', 'AGENT_HOME');
    return typeof wiredFor !== 'string' || existingTarget(wiredFor) === existingTarget(home)
      ? []
      : [
          `\`.codex/config.toml\` serves the agent from ${wiredFor}, not this home (a copied home keeps the old wiring), so Codex sessions here read and write that home — run \`${skill('upgrade')}\` from Codex in this home to rewire it`
        ];
  },
  launchIssue: () => {
    const home = FOLDERS.HOME;
    const issue = accountIssue(home, codexAccountOf(home), resolveEnv('CODEX_HOME') ?? codexDataDir());
    return issue === null
      ? null
      : {
          label: 'Account',
          banner: issue,
          section: `## ⚠️ Codex account\n\nThis agent has its own Codex account, but this session ${issue}\n\n**Report this to the operator before anything else.**`
        };
  },
  delivery: {
    kind: 'inject',
    files: staticContextFiles,
    glossaryIn: 'context',
    glossary: {
      pluginRoot: `in one of ${pluginName()}'s skills (its \`<path>\` runs through \`${pluginName()}/<version>/skills/\`), \`${PLUGIN_SOURCE_ROOT}\`, the checkout this session's hooks and MCP server run from, since that \`<path>\` is Codex's cached copy and can be an older version; in another plugin's skill, two folders above its SKILL.md`,
      skillDir: `in one of ${pluginName()}'s skills, \`${join(PLUGIN_SOURCE_ROOT, 'skills', '<skill>')}\` with the skill's name for \`<skill>\`; in another plugin's skill, the folder holding its SKILL.md`,
      toolPrefix: `\`mcp__${pluginName()}__<tool>\`, the same tool on this host's ${pluginName()} MCP server`,
      askUser:
        "in Plan mode, `request_user_input`, which returns the answer as its result, so carry on; otherwise, and for a multi-select question, ask in chat (the question, then numbered options, recommended first), then end your turn. Not `request_user_input_async`: Codex dismisses its card when your turn's final message renders",
      subagent:
        "this host's subagent tool if it offers one (`spawn_agent`); otherwise do each part yourself, one after another, to the same output contract",
      get reviewAgent() {
        return customAgent('pr-reviewer');
      },
      get researchAgent() {
        return customAgent('researcher');
      },
      unsavedAsk: `offer follow-ups as \`${codexSkill('ask')} <question>\` lines; a chat reply is saved`,
      skill: `\`${codexSkill('<name>')}\`; a bare \`/<name>\` is the home's \`.claude/skills/<name>/SKILL.md\``,
      webSearch: "this host's web search, or the agent's `web_search` tool",
      webFetch: "this host's page fetch, or `curl`",
      wiringWrite: "the agent's `wiring_write` tool, else this host's own file tools"
    }
  }
} satisfies HostAdapter;
