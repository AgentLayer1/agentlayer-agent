import { staticContextFiles } from '@/config';
import { type HookPayload, type HostAdapter, resultReply, RULES_INJECTED, type ToolCall } from '@/hosts/contract';
import { isRecord } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName } from '@/shared/naming';
import { nativeForm, resolvedPath, samePath } from '@/shared/paths';
import { homeOfSession } from '@/shared/settings-env';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, release as osRelease } from 'node:os';
import { basename, resolve } from 'node:path';

/** Antigravity keeps about 48,900 bytes of one injected message; each piece stays well under that. */
const PIECE_BYTES = 45_000;

/** Antigravity truncates any rule file past this, its workspace AGENTS.md included [rules § Size limits]. */
export const RULE_FILE_BYTES = 24_000;

/** The user's discovery manifest for plugins, which loads this checkout in place in every workspace. */
export const personalManifest = (): string => resolve(homedir(), '.gemini', 'config', 'plugins.json');

/** The Antigravity CLI's user settings, the only place it keeps permission rules and the sandbox switch. */
export const cliSettings = (): string => resolve(homedir(), '.gemini', 'antigravity-cli', 'settings.json');

/** Where the CLI keeps each MCP tool's schema, which it reads with its file tool before calling the tool. */
export const toolSchemas = (): string => resolve(homedir(), '.gemini', 'antigravity-cli', 'mcp');

/** A user file Antigravity owns, parsed; undefined when it is absent or unreadable. */
const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return undefined;
  }
};

/** Whether CLI settings turn the terminal sandbox on in every mode (it is otherwise on only in auto mode). */
const sandboxOnIn = (settingsPath: string): boolean => {
  const parsed = readJson(settingsPath);
  return isRecord(parsed) && parsed.enableTerminalSandbox === true;
};

const WINDOWS_SANDBOX_BUILD = 26_100;

/** What keeps Antigravity's terminal sandbox from holding on this machine, or null when it holds. */
export const sandboxProblem = (
  settingsPath: string,
  platform: NodeJS.Platform = process.platform,
  release: string = osRelease()
): string | null => {
  if (!sandboxOnIn(settingsPath)) {
    return `Antigravity's terminal sandbox is off in ${settingsPath}, so shell commands can reach the whole disk. Paste the settings from .state/updates/antigravity-user-config.md there, then restart Antigravity.`;
  }
  const build = Number(release.split('.')[2]);
  return platform === 'win32' && build < WINDOWS_SANDBOX_BUILD
    ? `Antigravity's terminal sandbox needs Windows 11 24H2 (build ${WINDOWS_SANDBOX_BUILD}) with the August 2026 update; this Windows is build ${build}, so the sandbox setting has no effect.`
    : null;
};

/** The folders a parsed discovery manifest names. */
export const entriesOf = (manifest: unknown): string[] => {
  const entries = isRecord(manifest) ? manifest.entries : undefined;
  return Array.isArray(entries)
    ? entries.flatMap((entry: unknown) => (isRecord(entry) && typeof entry.path === 'string' ? [entry.path] : []))
    : [];
};

/** The folders a discovery manifest file names; none when it is absent or unreadable. */
const manifestEntries = (manifest: string): string[] => entriesOf(readJson(manifest));

/** Whether any of a manifest's entries is the checkout at `root`, however the path to it is spelled. */
export const namesCheckout = (entries: string[], root: string): boolean => {
  const target = resolvedPath(root);
  return entries.some((path) => samePath(resolvedPath(path), target));
};

/** The user config, where turning a plugin off is keyed by its folder name. */
const userConfig = (): string => resolve(homedir(), '.gemini', 'config', 'config.json');

const turnedOff = (config: string): Set<string> => {
  const parsed = readJson(config);
  const plugins = isRecord(parsed) && isRecord(parsed.plugins) ? parsed.plugins : {};
  return new Set(
    Object.entries(plugins)
      .filter(([, state]) => isRecord(state) && state.enabled === false)
      .map(([name]) => name)
  );
};

/** The folders of the plugins Antigravity loads in every workspace and leaves on: installed copies, and the folders the personal manifest loads in place, which `agy plugin list` leaves out. */
export const pluginRoots = async (
  list: () => Promise<string>,
  user: { manifest: string; config: string } = { manifest: personalManifest(), config: userConfig() }
): Promise<string[]> => {
  const off = turnedOff(user.config);
  const installed = await list()
    .then((stdout) => {
      const copies: unknown = JSON.parse(stdout);
      return (Array.isArray(copies) ? copies : [])
        .filter(isRecord)
        .filter((copy) => copy.enabled === true && typeof copy.path === 'string')
        .map((copy) => String(copy.path));
    })
    .catch(() => []);
  return [...installed, ...manifestEntries(user.manifest).filter((path) => !off.has(basename(path)))];
};

/** Whether a discovery manifest file loads the checkout at `root`. */
export const manifestLoads = (manifest: string, root: string): boolean =>
  namesCheckout(manifestEntries(manifest), root);

interface AntigravityPayload {
  conversationId?: string;
  /** The top conversation's id, which a subagent's hooks carry instead of their own (1.5.22). */
  rootConversationId?: string;
  transcriptPath?: string;
  cwd?: string;
  workspacePaths?: string[];
  artifactDirectoryPath?: string;
  hookEventName?: string;
  lastUserInput?: string;
  toolCall?: { name?: string; args?: Record<string, unknown> };
}

/** Each file tool and the argument naming its path: the CLI's names (probe round 4) and the docs' [hooks § Supported tools]. */
const FILE_TOOLS: Record<string, { kind: 'read' | 'write' | 'search'; arg: string }> = {
  read_file: { kind: 'read', arg: 'Path' },
  view_file: { kind: 'read', arg: 'AbsolutePath' },
  list_dir: { kind: 'read', arg: 'DirectoryPath' },
  write_file: { kind: 'write', arg: 'Path' },
  edit_file: { kind: 'write', arg: 'Path' },
  write_to_file: { kind: 'write', arg: 'TargetFile' },
  replace_file_content: { kind: 'write', arg: 'TargetFile' },
  multi_replace_file_content: { kind: 'write', arg: 'TargetFile' },
  grep_search: { kind: 'search', arg: 'SearchPath' },
  find_by_name: { kind: 'search', arg: 'SearchDirectory' }
};

/** The agent's own server runs as `<plugin folder>_agent` (named after the checkout's folder, probe R5-3), read as the plugin's. */
const ownServer = (server: string): string =>
  server === `${pluginName()}_agent` || server === `${basename(PLUGIN_SOURCE_ROOT)}_agent` ? pluginName() : server;

const toolCallOf = (parsed: AntigravityPayload): ToolCall => {
  const name = parsed.toolCall?.name ?? '';
  const args = parsed.toolCall?.args ?? {};
  const text = (key: string): string | undefined => (typeof args[key] === 'string' ? args[key] : undefined);
  const command = text('CommandLine');
  if (name === 'run_command' && command !== undefined) {
    return { kind: 'shell', command, bypass: args.BypassSandbox === true };
  }
  const file = FILE_TOOLS[name];
  const path = file ? text(file.arg) : undefined;
  if (file && (path !== undefined || file.kind === 'search')) {
    return { kind: file.kind, path: path ?? parsed.cwd ?? '.' };
  }
  const server = text('ServerName');
  const tool = text('ToolName');
  return name === 'call_mcp_tool' && server !== undefined && tool !== undefined
    ? { kind: 'mcp', server: ownServer(server), tool }
    : { kind: 'other' };
};

const readPayload = (raw: string): HookPayload => {
  const parsed = JSON.parse(raw) as AntigravityPayload;
  const call = toolCallOf(parsed);
  // Reads only: a rewritten schema would change what a tool tells the model it does.
  const schemas = call.kind === 'read' || call.kind === 'search' ? [toolSchemas()] : [];
  // Below 1.5.22 there is no root id: a subagent's hooks carry no user input, and at its start its transcript doesn't exist yet.
  const child = parsed.rootConversationId
    ? parsed.rootConversationId !== parsed.conversationId
    : parsed.lastUserInput === '' &&
      (parsed.hookEventName !== 'SessionStart' || !parsed.transcriptPath || !existsSync(parsed.transcriptPath));
  return {
    sessionId: parsed.conversationId,
    transcriptPath: parsed.transcriptPath,
    // A command's own folder: a `cd` in an earlier command does not carry over.
    cwd:
      (parsed.toolCall?.name === 'run_command' && typeof parsed.toolCall.args?.Cwd === 'string'
        ? parsed.toolCall.args.Cwd
        : undefined) ?? parsed.cwd,
    origin: child ? 'child' : 'user',
    call,
    home: homeOfSession({
      workspacePaths: parsed.workspacePaths?.map((path) => nativeForm(path)),
      cwd: parsed.cwd === undefined ? undefined : nativeForm(parsed.cwd)
    }),
    hostFolders: [...(parsed.artifactDirectoryPath ? [parsed.artifactDirectoryPath] : []), ...schemas]
  };
};

/** UTF-8 bytes cut into runs of at most `max`, each ending on a character boundary. */
const cutBytes = (bytes: Buffer, max: number): Buffer[] => {
  if (bytes.length <= max) {
    return bytes.length > 0 ? [bytes] : [];
  }
  // A continuation byte (10xxxxxx) sits inside a character, so the cut steps back to the byte that starts one.
  const end = [0, 1, 2, 3].map((back) => max - back).find((at) => ((bytes[at] ?? 0) & 0xc0) !== 0x80) ?? max;
  return [bytes.subarray(0, end), ...cutBytes(bytes.subarray(end), max)];
};

/** Text split into pieces of at most `max` UTF-8 bytes, at line breaks where it can; joining them restores it. */
export const splitPieces = (text: string, max: number = PIECE_BYTES): string[] =>
  text
    .split(/(?<=\n)/)
    .flatMap((line) => cutBytes(Buffer.from(line), max))
    .reduce<{ parts: Buffer[]; size: number }[]>((pieces, line) => {
      const last = pieces.at(-1);
      return last !== undefined && last.size + line.length <= max
        ? [...pieces.slice(0, -1), { parts: [...last.parts, line], size: last.size + line.length }]
        : [...pieces, { parts: [line], size: line.length }];
    }, [])
    .map((piece) => Buffer.concat(piece.parts).toString('utf-8'));

const policyReply: NonNullable<HostAdapter['policyReply']> = (decision) =>
  decision === null ? { code: 0 } : { stdout: JSON.stringify(decision), code: 0 };

const injectSteps = (pieces: string[]): string =>
  JSON.stringify({ injectSteps: pieces.map((piece) => ({ systemMessage: { systemMessage: piece } })) });

export const antigravityHost = {
  name: 'antigravity',
  title: 'Antigravity',
  column: 'Agy',
  capabilities: {
    manual: {
      level: 'partial',
      note: 'Antigravity reads the first 24 KB itself; the session-start hook sends the rest'
    },
    context: RULES_INJECTED,
    banner: {
      level: 'partial',
      note: "the first reply relays it word for word, after your first message: no hook runs before it, and Antigravity's user_markdown no longer crashes its hook runner but still draws nothing (1.5.30)"
    },
    capture: {
      level: 'partial',
      note: "no session-end event: the hooks save every ten turns, and any host's next session start or end saves the rest; capture doesn't read which skill an Antigravity prompt ran, so an ask's exchange is saved like any other"
    },
    guard: {
      level: 'partial',
      note: "since 1.5.25 a hook that crashes, times out or can't start (bun missing, a broken checkout) lets the call through; every refusal the hook makes still holds"
    },
    rules: {
      level: 'partial',
      note: "its sandbox and path rules live only in the operator's own settings, so until they paste the note the hook checks each tool call and nothing holds what a command goes on to read; after it, a file only a wildcard deny covers is blocked for every program once the upgrade lists it, and one created since only by the hook, which holds an edit rule for the file tools but not for shell commands"
    },
    tools: {
      level: 'partial',
      note: "the agent's own tools run unless the home asks about or denies them: Antigravity can't allow a skill's tools only while it runs, and loads the plugin in every folder, where the session start tells the model they work only in a home"
    },
    skills: { level: 'yes' },
    agents: {
      level: 'partial',
      note: "the plugin's agents load with Antigravity's default tools, which have no shell (still so on 1.5.27), so each plugin agent runs as a built-in subagent: its tool list doesn't apply, and its rules travel in its brief"
    },
    ask: { level: 'yes' },
    setup: { level: 'yes' },
    radar: {
      level: 'partial',
      note: "Antigravity records no branch for a session, and a session it hasn't titled yet is named by its first prompt"
    },
    live: {
      level: 'partial',
      note: 'working from its first tool call, waiting on a permission while its approval prompt shows (read by the plugin\'s status line, so only where it is set), and idle at each turn end; it never says it waits on an answer, and with no end event a closed conversation shows as idle until the day-old sweep'
    },
    statusline: { level: 'yes' },
    team: { level: 'yes' },
    mods: {
      level: 'no',
      note: 'instant commands, the heartbeat, bands and notices are mods, which only Claude Code runs'
    },
    responsibilities: {
      level: 'partial',
      note: 'listed, written and paused here, and card and check jobs run from cron, but model work needs a heartbeat running in Claude Code or Codex'
    },
    inbox: {
      level: 'partial',
      note: "Start on an inbox card opens a Claude Code or Codex session; the dashboard's Today tab lists each card's commands. A question a session here left behind never becomes a card"
    }
  },
  setup: `Add { "path": "${PLUGIN_SOURCE_ROOT}" } to the entries in ~/.gemini/config/plugins.json, start Antigravity in this home, run the upgrade skill, and paste the settings from the note it writes (.state/updates/antigravity-user-config.md)`,
  readPayload,
  homeFromPayload: true,
  policyReply,
  // Antigravity reads a JSON reply on exit 0; `{}` would refuse the call, so a pass writes nothing.
  guardReply: (refusal) => policyReply(refusal === null ? null : { decision: 'deny', reason: refusal }),
  sessionStartReply: (result) => {
    if (result.error) {
      return {
        stdout: injectSteps([`The ${pluginName()} plugin could not load the agent's context: ${result.error}`]),
        code: 0
      };
    }
    // Plain text, not an HTML comment: the model read a comment as a hidden instruction and moved the banner to the end.
    const banner = result.systemMessage.trim()
      ? `Session banner from the ${pluginName()} plugin, for the operator, which Antigravity can't show on screen. Before your first tool call, write all of it, word for word, in a \`text\` code block as your opening message, unless the request asks for a set output format:\n${result.systemMessage.replace(/^\n+/, '').trimEnd()}\n\n`
      : '';
    const pieces = splitPieces(banner + result.additionalContext);
    return pieces.length === 0 ? { code: 0 } : { stdout: injectSteps(pieces), code: 0 };
  },
  // The plugin loads in every folder (a home's own plugins.json can't name a checkout outside it), so outside a home
  // the model is told its skills and tools don't apply, or it reaches for them looking for one.
  outsideHomeReply: () => ({
    stdout: injectSteps([
      `<!-- ${pluginName()} · harness: antigravity: this folder isn't an agent home, and the ${pluginName()} plugin's skills and tools work only inside one, except the init skill, which makes a folder holding no agent yet (no SOUL.md) a new agent's home. Answer as Antigravity without them, and don't offer them; asked to set up an agent in such a folder, run the init skill; asked for another skill, or for init where a SOUL.md already sits, say to start Antigravity in the agent's home folder. -->`
    ]),
    code: 0
  }),
  launchDir: () => undefined,
  terminal: () => false,
  // A Stop hook's reply can keep the turn going, and its runner reads a reply as a pass only when there is none.
  captureReply: (result, mode) => (mode === 'turn-end' ? { code: 0 } : resultReply(result)),
  recordsConversations: true,
  guard: { cdCarries: false, powershellOn: (platform) => platform === 'win32' },
  floor: {
    binary: 'agy',
    version: '1.5.27',
    why: "a hook's ask or deny that holds on every tool, MCP tools included (1.5.27), asking before a file read or write a home rule asks about (1.5.24), approvals that hold for one call only (1.5.23), and the root conversation id that tells a subagent apart (1.5.22)",
    update: 'agy update'
  },
  skill: (name) => `the ${name} skill`,
  usedBy: () => manifestLoads(personalManifest(), PLUGIN_SOURCE_ROOT),
  homeIssues: () => [],
  machineIssues: () => {
    const problem = sandboxProblem(cliSettings());
    return problem === null ? [] : [problem];
  },
  launchIssue: () => {
    const problem = sandboxProblem(cliSettings());
    return problem === null
      ? null
      : {
          label: 'Sandbox',
          banner: problem,
          section: `## ⚠️ Sandbox\n\n${problem} **Tell the operator before anything else.** The upgrade skill writes that note.`
        };
  },
  delivery: {
    kind: 'inject',
    files: staticContextFiles,
    manualReadUpTo: RULE_FILE_BYTES,
    glossaryIn: 'rule',
    glossary: {
      pluginRoot: "two folders above the skill's SKILL.md",
      skillDir: 'the folder holding the SKILL.md',
      toolPrefix: `\`call_mcp_tool\` with the agent's server as \`ServerName\` (the one ending \`_agent\` that offers \`ping\`) and the tool as \`ToolName\`; another server's \`mcp__<server>__<tool>\` is \`call_mcp_tool\` with that server's name`,
      askUser: '`ask_question`',
      subagent: '`invoke_subagent`',
      reviewAgent:
        "a built-in type that can run commands, never the plugin's `pr-reviewer`, which loads here without a shell",
      researchAgent:
        "a built-in subagent type, since the plugin's agents load here with Antigravity's default tools; its brief carries the reader's rules in full",
      unsavedAsk:
        'an ask this host saves like any other work, since capture here cannot tell it apart: say so in one line at the top of the first answer',
      skill:
        'the skill by its name ("use the <name> skill"); when the body you were given stops before the skill does, read the rest from its SKILL.md in ranges',
      webSearch: '`search_web`',
      webFetch: '`read_url_content`',
      wiringWrite:
        "the agent's `wiring_write` tool, with the file's path from the home and its whole new content: read the file first and pass all of it, changed. Antigravity asks the operator before each call. A step's `cp` or redirect into the wiring goes through it too: read the source and pass its content; the folders are made for you"
    }
  }
} satisfies HostAdapter;
