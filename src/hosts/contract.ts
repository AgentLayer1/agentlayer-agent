import type { SessionStartResult } from '@/hooks/session-start';
import type { DialectTerm } from '@/hosts/dialect';
import type { CaptureMode, CaptureSessionResult } from '@/knowledge/session-capture';

/**
 * Every host the plugin runs inside. A name is stored in installed homes' hook commands, in day-file headers and
 * in the pending-capture queue, so it never changes.
 */
export const HOST_NAMES = ['claude', 'codex', 'antigravity'] as const;

export type HostName = (typeof HOST_NAMES)[number];

export const isHostName = (value: string): value is HostName => HOST_NAMES.some((name) => name === value);

/**
 * What the agent can do on a host, in the order `hosts status` lists them, with each row's short label.
 */
export const CAPABILITIES = [
  { id: 'manual', label: 'Manual' },
  { id: 'context', label: 'Session context' },
  { id: 'banner', label: 'Banner shown' },
  { id: 'capture', label: 'Capture' },
  { id: 'guard', label: 'Shell guard' },
  { id: 'rules', label: 'Home rules' },
  { id: 'tools', label: 'Agent tools' },
  { id: 'skills', label: 'Skills' },
  { id: 'agents', label: 'Plugin agents' },
  { id: 'ask', label: 'Question prompt' },
  { id: 'setup', label: 'Setup, upgrade' },
  { id: 'mods', label: 'Mods' },
  { id: 'radar', label: 'Session radar' },
  { id: 'live', label: 'Live state' },
  { id: 'statusline', label: 'Status line' },
  { id: 'team', label: 'Team plugin flows' },
  { id: 'responsibilities', label: 'Responsibilities' },
  { id: 'inbox', label: 'Inbox Start' }
] as const;

export type Capability = (typeof CAPABILITIES)[number]['id'];

export type Support = { level: 'yes' } | { level: 'partial' | 'no'; note: string };

/** A capture's result as JSON, the answer a host that reads none gets, for the log of whoever ran it. */
export const resultReply = (result: CaptureSessionResult): HookReply => ({
  stdout: `${JSON.stringify(result, null, 2)}\n`,
  code: 0
});

/** A host that loads no rule of the home's by itself gets them from the session-start hook. */
export const RULES_INJECTED = {
  level: 'partial',
  note: "the home's `.claude/rules/` for every file are sent at session start; one for some files is named there for the agent to open, not loaded when such a file is"
} as const satisfies Support;

/** What only Claude Code can do, for every other host's capability table. */
export const CLAUDE_CODE_ONLY = {
  mods: {
    level: 'no',
    note: 'instant commands, the heartbeat, bands and notices are mods, which only Claude Code runs'
  },
  responsibilities: {
    level: 'partial',
    note: 'listed, written and paused here, and card and check jobs run from cron, but model work needs a Claude Code tab running /heartbeat'
  },
  inbox: {
    level: 'partial',
    note: "Start on an inbox card opens a Claude Code or Codex session; the dashboard's Today tab lists each card's commands"
  }
} as const satisfies Partial<Record<Capability, Support>>;

export interface GuardPolicy {
  /**
   * A shell `cd` carries over to the host's next command.
   */
  cdCarries: boolean;
  powershellOn: (platform: NodeJS.Platform) => boolean;
}

/** Every command that starts a session: the whole of what the Mac app agrees to run. */
export const START_COMMANDS = ['claude', 'agent', 'codex', 'agent --codex'] as const;

export type StartCommand = (typeof START_COMMANDS)[number];

export interface SessionStart {
  /** What a terminal in the home runs, before the first message. */
  command: (home: string) => StartCommand;
  /** Why a session here would open without the agent, and what to do about it; null when it wouldn't. */
  notReady: (home: string) => string | null;
  /** Any text is safe as the first message: the host runs none of it itself and starts no skill a quote names. */
  takesAnyText: boolean;
}

export type EngineContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly dataUrl: string };

export interface EngineTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** One of the plugin's own, which the operator may have turned off in the host. */
  readonly isPlugins: boolean;
}

/** Runs a command in the host's own sandbox, under the limits the home set for it. */
export interface EngineSandbox {
  readonly run: (
    command: readonly string[],
    timeoutMs: number
  ) => Promise<{ readonly code: number; readonly out: string; readonly err: string }>;
}

export interface EngineJob {
  /** The whole of what the job is told. */
  readonly brief: string;
  /** A Claude model the job asked for, read as how hard to think; absent for the home's own setting. */
  readonly model?: string;
  readonly tools: readonly EngineTool[];
  /** Carries out a call the model made, or refuses it. Called one at a time. */
  readonly answer: (
    tool: string,
    input: unknown,
    sandbox: EngineSandbox
  ) => Promise<{ readonly content: readonly EngineContent[]; readonly ok: boolean }>;
}

/** How a job ended, as the tick reads it: `answer` when it finished, any other reason when it was cut short. */
export interface EngineEnd {
  readonly reason: string;
  readonly answer: string;
}

export interface EngineRun {
  /** Resolves once the job is over and its helpers are gone; never rejects. */
  readonly ended: Promise<EngineEnd>;
  readonly stop: (reason: string) => void;
}

/** What carries out a heartbeat's jobs for a host whose sessions the heartbeat can't live in. */
export interface Engine {
  readonly start: (home: string, job: EngineJob) => EngineRun;
}

export interface HostFloor {
  /**
   * The command that runs the host, when it differs from the host's name.
   */
  binary?: string;
  version: string;
  why: string;
  update: string;
}

/**
 * The session-start hook sends the static stack, with a glossary for the skills' Claude Code terms.
 */
export interface InjectDelivery {
  kind: 'inject';
  /** The files the hook sends, in order. */
  files: () => string[];
  /** The host reads the manual itself only up to this many bytes, so the hook sends the rest. */
  manualReadUpTo?: number;
  glossary: Record<DialectTerm, string>;
  /** Where the glossary reaches the session: the injected context, or an always-on rule the plugin ships. */
  glossaryIn: 'context' | 'rule';
}

/**
 * A tool call as the hook layer sees it, whatever the host calls the tool and its arguments.
 */
export type ToolCall =
  | { kind: 'shell'; command: string; /** The call asks to run outside the host's sandbox. */ bypass?: boolean }
  | { kind: 'read' | 'write' | 'search'; path: string }
  | { kind: 'mcp'; server: string; tool: string }
  | { kind: 'other' };

/**
 * A hook payload in the host-neutral shape the hook verbs read.
 */
export interface HookPayload {
  sessionId?: string;
  transcriptPath?: string;
  cwd?: string;
  /** `child` for a subagent's conversation, which gets no context and no capture of its own. */
  origin: 'user' | 'child';
  call: ToolCall;
  /** The agent home the session works in, for a host whose hooks run outside it; absent when it works in none. */
  home?: string;
  /** Folders the host keeps for the session itself (its artifacts), which its file tools may always use. */
  hostFolders?: string[];
}

/**
 * What a home's rules decide for a tool call, in a host that can ask: null leaves the call to the host's own rules.
 */
export type PolicyDecision = { decision: 'deny' | 'force_ask'; reason: string } | { decision: 'auto_approve' } | null;

/**
 * What a hook verb writes and the code it exits with.
 */
export interface HookReply {
  stdout?: string;
  stderr?: string;
  code: number;
}

/**
 * A problem with how this session was started: the banner's label and line, and the context section that has the
 * agent report it.
 */
export interface LaunchIssue {
  label: string;
  banner: string;
  section: string;
}

/**
 * How the operator runs the named skill on a host: what the plugin writes wherever its own text names one.
 */
export type SkillCommand = (name: string) => string;

export interface HostAdapter {
  name: HostName;
  title: string;
  /** The title in a narrow table column. */
  column: string;
  capabilities: Record<Capability, Support>;
  /** How the operator wires a home for this host, for a home that isn't. */
  setup: string;
  readPayload: (raw: string) => HookPayload;
  /**
   * The guard's answer: `null` lets the call through.
   */
  guardReply: (refusal: string | null) => HookReply;
  /**
   * The policy hook's answer, for a host that runs it on every tool call.
   */
  policyReply?: (decision: PolicyDecision) => HookReply;
  /**
   * The hooks run outside the home, so each verb takes the home from the payload and does nothing without one.
   */
  homeFromPayload?: true;
  /**
   * A mod reports the session's live state as it changes, waits on the operator included, so its tool hooks don't.
   */
  liveFromMod?: true;
  sessionStartReply: (result: SessionStartResult) => HookReply;
  /**
   * The session start's answer in a folder that isn't a home, for a host that loads the plugin in every folder.
   */
  outsideHomeReply?: () => HookReply;
  /**
   * The folder the session was launched from, where the hook's cwd can drift away from it.
   */
  launchDir: () => string | undefined;
  /**
   * `import`: the host loads the static stack itself.
   */
  delivery: { kind: 'import' } | InjectDelivery;
  /**
   * The host's terminal renders ANSI colour and draws the mods' prompt row.
   */
  terminal: () => boolean;
  /**
   * How a session capture answers the hook that ran it.
   */
  captureReply: (result: CaptureSessionResult, mode: CaptureMode) => HookReply;
  /**
   * The host has no session-end event, so its hooks record each conversation for the drain to save.
   */
  recordsConversations: boolean;
  guard: GuardPolicy;
  floor: HostFloor;
  /**
   * The home is wired for this host.
   */
  usedBy: (home: string) => boolean;
  /**
   * How a session opens on this host; absent on one the operator can't choose to open sessions in.
   */
  session?: SessionStart;
  /**
   * Runs the heartbeat's jobs here; absent on a host with none, and on Claude Code, whose own tab does it.
   */
  engine?: Engine;
  skill: SkillCommand;
  /**
   * Problems in the home's wiring for this host, one line each, naming skills the session host's way.
   */
  homeIssues: (home: string, skill: SkillCommand) => string[];
  /**
   * What the home's commands may reach under this host, for a host whose limit can be off; undefined when it can't be told.
   */
  networkStatus?: (home: string) => string | undefined;
  /**
   * Problems in this machine's own setup for the host, whatever session is asking, one line each.
   */
  machineIssues: () => string[];
  /**
   * Checked for the session's own host only, unlike `homeIssues`.
   */
  launchIssue: () => LaunchIssue | null;
}
