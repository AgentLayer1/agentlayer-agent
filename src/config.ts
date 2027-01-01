import { mkdirSync, writeFileSync } from '@/shared/home-files';
import { PLUGIN_SOURCE_ROOT, agentSlug, dataDirOf, pluginName, pluginVersion } from '@/shared/naming';
import { agentHomePath, env, isAgentHome, secretStatus } from '@/shared/env';
import type { Location } from '@/keystore/registry';
import { expandTilde } from '@/shared/paths';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Creates the home's `secrets/.env` empty and readable by its owner alone when it's missing; an existing one is left as
 * it is. The agent can't create it (its shell and file tools are denied the folder), so the plugin does, before the
 * operator is asked to add lines to it.
 */
export const ensureSecretsFile = (): void => {
  mkdirSync(secretsRoot(), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(resolve(secretsRoot(), '.env'), '', { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw err;
    }
  }
};

// Path roots resolve LIVE on every access, never frozen at import — matching what
// `@/shared/env` already does for the secrets file. Freezing them made every path in the
// server depend on which module happened to import config FIRST: anything that set
// `AGENT_HOME` afterwards (a hook, the CLI, a test) silently lost, and a test suite could
// be pointed at the operator's real brain by an unrelated import elsewhere.
//
// `agentHomePath()` is `AGENT_HOME` when set, else the nearest
// home above cwd carrying this agent's data dir, else cwd (pre-init). The walk-up means a
// server or hook launched inside a code repo still resolves the operator's home instead of
// anchoring data-dir state and session captures to the repo. It caches its walk into
// `AGENT_HOME`, so repeat calls are an env read plus a `resolve`.
const homeRoot = (): string => agentHomePath();
const knowledgeRoot = (): string => resolve(homeRoot(), 'knowledge');
const dataRoot = (): string => dataDirOf(homeRoot());
const ledgerRoot = (): string => resolve(dataRoot(), 'ledger');
const cacheRoot = (): string => resolve(dataRoot(), 'cache');
const liveRootOf = (home: string): string => resolve(dataDirOf(home), 'live');
const liveRoot = (): string => liveRootOf(homeRoot());
/** A given home's live-state folder, for a reader that knows the home without resolving it (the status line). */
export const liveStateDirOf = (home: string): string => resolve(liveRootOf(home), 'sessions');
const secretsRoot = (): string => resolve(dataRoot(), 'secrets');

/**
 * The Claude subscription a home bills its own sessions to, passed by its `agent` shell launcher as `--settings`.
 */
export const claudeSubscriptionOf = (home: string): string => resolve(dataDirOf(home), 'secrets', '.env.claude.json');

/** Which host the operator opens a home's sessions in: written by `hosts use`, absent until they choose. */
export const hostChoiceOf = (home: string): string => resolve(dataDirOf(home), 'ledger', 'host.json');

/**
 * What starts Claude in a home: `agent` when it bills its own subscription (the shell launcher passes it as
 * `--settings`), else `claude`.
 */
export const homeLauncher = (home: string): 'agent' | 'claude' =>
  existsSync(claudeSubscriptionOf(home)) ? 'agent' : 'claude';

// Env values + secret loading live in `@/shared/env` (a config-free module — see
// its header for why it's kept apart).
// Importing it self-loads `<data-dir>/secrets/.env`; `env()` below reads through it.

export interface SecretEntry {
  name: string;
  present: boolean;
  /** Where the value lives: the file, or the adapter a `secrets/.env` reference points at. */
  location: Location;
}

/**
 * Presence-only inventory of the secret store, for the dashboard. Env keys come
 * from what was loaded at boot (names only — values never leave config); the
 * Google/Slack OAuth files are checked on disk so a mid-session auth shows up
 * without a restart. Rows appear only once each auth flow has created its dir,
 * so homes that never connect Google/Slack aren't shown empty rows; Slack has
 * one row per signed-in workspace, `slack/<team id>`.
 */
export function listSecretEntries(): SecretEntry[] {
  const FILE: Location = 'file';
  const googleDir = resolve(secretsRoot(), 'google');
  const google = existsSync(googleDir)
    ? [
        {
          name: 'google/oauth-client',
          present: existsSync(resolve(googleDir, 'google-oauth-client.json')),
          location: FILE
        },
        { name: 'google/tokens', present: existsSync(resolve(googleDir, 'google-tokens.json')), location: FILE }
      ]
    : [];
  const slackDir = resolve(secretsRoot(), 'slack');
  const slack = existsSync(slackDir)
    ? readdirSync(slackDir)
        .filter((name) => /^T[A-Z0-9]+\.json$/.test(name))
        .sort()
        .map((name) => ({ name: `slack/${name.slice(0, -5)}`, present: true, location: FILE }))
    : [];
  return [
    ...secretStatus().map(({ name, location, problem }) => ({ name, present: !problem, location })),
    ...google,
    ...slack
  ];
}

const isTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const CONFIGURED_TIMEZONE = env('AGENT_TIMEZONE');
const VALID_TIMEZONE = CONFIGURED_TIMEZONE && isTimeZone(CONFIGURED_TIMEZONE) ? CONFIGURED_TIMEZONE : undefined;

/** Set when `AGENT_TIMEZONE` names no time zone; every date then uses the system's, and session start says so. */
export const TIMEZONE_ISSUE =
  CONFIGURED_TIMEZONE && !VALID_TIMEZONE
    ? `AGENT_TIMEZONE is "${CONFIGURED_TIMEZONE}", which isn't an IANA time zone (e.g. Asia/Kuala_Lumpur); dates use the system zone until it's fixed.`
    : undefined;

export const TIMEZONE = VALID_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The operator's home-base IANA timezone, set via `AGENT_HOME_TIMEZONE` in
 *  `.claude/settings.local.json` `env`. When set and different from `TIMEZONE`,
 *  the SessionStart context flags the operator as traveling. */
export const HOME_TIMEZONE = env('AGENT_HOME_TIMEZONE') || '';

/**
 * Set by the subscription file's `env`, so a session can tell it started with that file:
 * Claude Code keeps the token itself out of hook and tool environments.
 */
export const SUBSCRIPTION_MARKER = 'AGENT_SUBSCRIPTION';

const openerTemplate = (template: string): string =>
  /^[a-z][a-z0-9.+-]*:\/\//i.test(template) && template.includes('{path}') ? template : '';

/** URL template the dashboard uses to open files in an app, `{path}` being the URL-encoded absolute path. Set via
 *  the `MARKDOWN_URL` env var (e.g. in `.claude/settings.local.json` `env`); empty, or a value without a scheme and
 *  `{path}`, means plain `file://` links. */
export const MARKDOWN_URL = openerTemplate(env('MARKDOWN_URL') ?? '');

/** This plugin's name, from its manifest. */
export const PLUGIN_NAME = pluginName();

/** The agent's handle, from the manifest: its MCP server's key, and its name in task frontmatter and threads. */
export const AGENT_SLUG = agentSlug();

/** How Claude Code names this plugin's MCP tools in permission rules:
 *  `${MCP_PREFIX}<tool>`. */
export const MCP_PREFIX = `mcp__plugin_${PLUGIN_NAME}_${AGENT_SLUG}__`;

export const PLUGIN_VERSION = pluginVersion();

/**
 * Filesystem layout. Plugin-relative entries are plain values (fixed for the process);
 * everything home-relative is a getter, so each read reflects the current `AGENT_HOME`.
 */
export const FOLDERS = {
  ROOT: PLUGIN_SOURCE_ROOT,
  TEMPLATES: resolve(PLUGIN_SOURCE_ROOT, 'templates'),
  get HOME() {
    return homeRoot();
  },
  get DATA() {
    return dataRoot();
  },
  /** Events waiting for the heartbeat, one JSON file each. */
  get INBOX() {
    return resolve(dataRoot(), 'inbox');
  },
  /** Each attention page's last queue pull: queue.json for the home page, queue.<slug>.json per project. */
  get ATTENTION_QUEUES() {
    return resolve(cacheRoot(), 'attention');
  },
  /** Each started session's prompt, a proposal's or a note's, `<id>.prompt`. */
  get PROMPTS() {
    return resolve(liveRoot(), 'prompts');
  },
  /** What App Store review reads have learned about each app's storefronts: <appId>.json. */
  get APPSTORE() {
    return resolve(cacheRoot(), 'appstore');
  },
  /** The web sidebar's feed: data.js and rev.js, scripts the page loads from disk, and data.json (sidebar/feed.ts). */
  get SIDEBAR_FEED() {
    return resolve(cacheRoot(), 'sidebar');
  },
  /** Session capture's lock, its queue of deferred captures, and the conversations a host never ended. */
  get CAPTURE() {
    return resolve(liveRoot(), 'capture');
  },
  /** Each responsibility's scratch folder, `<name>/`. */
  get SCRATCH() {
    return resolve(liveRoot(), 'scratch');
  },
  /** Answers on their way to an open session, a file each: where no agent can write, since each goes in as the operator's. */
  get ANSWERS() {
    return resolve(secretsRoot(), 'answers');
  },
  /** Deny-gated secrets dir (0700). */
  get SECRETS() {
    return secretsRoot();
  },
  get LOGS() {
    return resolve(dataRoot(), 'logs');
  },
  get KNOWLEDGE() {
    return knowledgeRoot();
  },
  get USER_KNOWLEDGE() {
    return resolve(knowledgeRoot(), 'user');
  },
  get MEMORY() {
    return resolve(knowledgeRoot(), 'memory');
  },
  get CONCEPTS() {
    return resolve(knowledgeRoot(), 'concepts');
  },
  get SESSIONS() {
    return resolve(knowledgeRoot(), 'raw', 'sessions');
  },
  get USER_RAW() {
    return resolve(knowledgeRoot(), 'raw', 'user');
  },
  get INBOX_RAW() {
    return resolve(knowledgeRoot(), 'raw', 'inbox');
  },
  get INBOX_ARCHIVE() {
    return resolve(knowledgeRoot(), 'raw', 'archive', 'inbox');
  },
  get PROJECTS() {
    return resolve(homeRoot(), 'projects');
  },
  get REPORTS() {
    return resolve(homeRoot(), 'reports');
  },
  get ASSETS() {
    return resolve(homeRoot(), 'assets');
  },
  get SCRIPTS() {
    return resolve(homeRoot(), 'scripts');
  },
  get HOME_FLOWS() {
    return resolve(homeRoot(), 'extensions', 'flows');
  },
  get HOME_RESPONSIBILITIES() {
    return resolve(homeRoot(), 'extensions', 'responsibilities');
  },
  get SKILL_EXTENSIONS() {
    return resolve(homeRoot(), 'extensions', 'skills');
  },
  /** Each open session's live state, written by its own hooks: a file per session. */
  get LIVE_STATE() {
    return liveStateDirOf(homeRoot());
  }
} as const;

/** Browser/Playwright settings shared by the `browser-flows` skill scripts (and any future
 * capture-tool consumers). Single source so paths + tunables don't drift. */
export const BROWSER = {
  get STATE_DIR() {
    return resolve(dataRoot(), 'browser');
  },
  get CAPTURES_DIR() {
    return resolve(FOLDERS.REPORTS, 'captures');
  },
  INTERACTIVE_ARGS: ['--window-size=1280,900', '--window-position=120,80'] as readonly string[],
  PDF_FORMAT: 'A4',
  RENDER_TIMEOUT_MS: 15_000,
  LOGIN_WAIT_MS: 300_000,
  FLOW_TIMEOUT_MS: 900_000
} as const;

/** Extra git repos surfaced in the SessionStart context alongside the knowledge
 * directory. Configure via `AGENT_GIT_REPOS` (comma-separated paths, `~`
 * expanded). The basename of
 * each path is used as its section label. */
export const extraGitRepos = (): readonly string[] =>
  (env('AGENT_GIT_REPOS') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(expandTilde);

/**
 * Every checkout this home is configured against — the configured code path first, then the
 * git-repos list — deduped AFTER tilde expansion, so two spellings of one repo can't be
 * treated as two.
 */
export const configuredRepoPaths = (): string[] => [
  ...new Set([expandTilde(env('AGENT_CODE_PATH')?.trim() ?? ''), ...extraGitRepos()].filter(Boolean))
];

/** Well-known files. Getters, for the same reason as FOLDERS. */
export const FILES = {
  /** Static Agent OS dashboard — regenerated by the `dashboard` tool / sync. */
  get DASHBOARD() {
    return resolve(homeRoot(), 'dashboard.html');
  },
  /** What the agent may do without the operator, in the home's own words; a plugin default stands in without it. */
  get DELEGATION() {
    return resolve(homeRoot(), 'extensions', 'delegation.md');
  },
  /** The web sidebar, written beside the dashboard on every rebuild (sidebar/page.ts). */
  get SIDEBAR_PAGE() {
    return resolve(homeRoot(), 'dashboard.sidebar.html');
  },
  /** HOME-root strategic roadmap (roadmap skill output) — when present, the
   *  dashboard links it as the first surface. */
  get ROADMAP() {
    return resolve(homeRoot(), 'roadmap.html');
  },
  get KNOWLEDGE_STATE() {
    return resolve(dataRoot(), 'knowledge.json');
  },
  /** HOME template baseline — which plugin version this home's scaffolded files
   *  (AGENTS.md, SOUL.md, settings, rules…) were last reconciled to. Written by
   *  `/init` (fresh homes) and `/agentlayer:upgrade` (thereafter); read by the
   *  banner + dashboard to flag pending HOME migrations. See version.ts. */
  get VERSION() {
    return resolve(dataRoot(), 'version.json');
  },
  /** Planning watermarks (`goals-week`…) stamped by `skills/sync/scripts/watermark.ts`, plus
   *  the runtime keys in `Cadence` (shared/cadence.ts). */
  get CADENCE() {
    return resolve(dataRoot(), 'cadence.json');
  },
  /** The self-review watermark: what each pass settled, retired or counts, and when it last ran (sync reads it). */
  get REVIEW() {
    return resolve(dataRoot(), 'review.json');
  },
  /** Which `.state` layout the home is on, written last by the upgrade that moved it there. */
  get LAYOUT() {
    return resolve(ledgerRoot(), 'layout.json');
  },
  /** The job book's durable half: each job's history and last outcomes, and the day's counts (responsibilities/ledger.ts). */
  get JOBS() {
    return resolve(ledgerRoot(), 'jobs.json');
  },
  /** The job book's live half, under the same lock: the runs going, each job's pending slot, the wake and settle clocks,
   *  and the inbox events already taken (responsibilities/ledger.ts). */
  get RUNS() {
    return resolve(liveRoot(), 'heartbeat', 'runs.json');
  },
  /** Snooze streaks and snoozed-through dates per notice (notices/ledger.ts). */
  get NOTICES() {
    return resolve(ledgerRoot(), 'notices.json');
  },
  /** The notes the agent sent on its own, and how each was received (notes/ledger.ts). */
  get NOTES() {
    return resolve(ledgerRoot(), 'notes.json');
  },
  /** The heartbeat's lock and beat: who runs its model work, written only by whoever holds it. */
  get RUNNER() {
    return resolve(liveRoot(), 'heartbeat', 'runner.json');
  },
  /** When the operator last prompted in the runner's own tab, written by its mod; the tick reads it as the home in use. */
  get RUNNER_PROMPT() {
    return resolve(liveRoot(), 'heartbeat', 'prompt.json');
  },
  /** The heartbeat's view, written by every tick (heartbeat/view.ts). */
  get HEARTBEAT_VIEW() {
    return resolve(cacheRoot(), 'heartbeat.json');
  },
  /** The same view as a script, so dashboard.html can load it from disk. */
  get HEARTBEAT_VIEW_JS() {
    return resolve(cacheRoot(), 'heartbeat.js');
  },
  /** The operator's calendar, as far as they share it with this agent. Oppi for Mac writes it (calendar/read.ts). */
  get CALENDAR() {
    return resolve(cacheRoot(), 'calendar.json');
  },
  /** Held while a sync or a brain refresh runs, so only one runs at a time (shared/sync-lock.ts). */
  get SYNC_LOCK() {
    return resolve(liveRoot(), 'sync.lock');
  },
  /** Sessions the agent proposes (proposals/ledger.ts). */
  get PROPOSALS() {
    return resolve(ledgerRoot(), 'proposals.json');
  },
  /** The last knowledge_lint run's report (knowledge/lint.ts). */
  get LINT() {
    return resolve(cacheRoot(), 'lint.md');
  },
  /** The plugin roots the responsibilities last loaded from, so a hook can load them without asking the host. */
  get RESPONSIBILITY_ROOTS() {
    return resolve(cacheRoot(), 'roots.json');
  },
  get REPORTS_INDEX() {
    return resolve(FOLDERS.REPORTS, 'index.md');
  },
  /** Hand-kept list of reports pinned to the dashboard sidebar. */
  get REPORTS_PINNED() {
    return resolve(FOLDERS.REPORTS, 'pinned.md');
  },
  get SOUL() {
    return resolve(homeRoot(), 'SOUL.md');
  },
  get IDENTITY() {
    return resolve(homeRoot(), 'IDENTITY.md');
  },
  /** The agent's operating manual — harness-neutral, read natively by every
   *  AGENTS.md-aware CLI. Claude Code reaches it through the CLAUDE bridge. */
  get AGENTS() {
    return resolve(homeRoot(), 'AGENTS.md');
  },
  /** The Claude Code bridge: `@-imports` the manual + identity stack and holds
   *  the rules that apply only under Claude Code. Lives in `.claude/` so the
   *  home root carries one manual, not one per harness. */
  get CLAUDE() {
    return resolve(homeRoot(), '.claude', 'CLAUDE.md');
  },
  /** A root CLAUDE.md is the operator's own project file, never the agent's; the dashboard lists it. */
  get CLAUDE_ROOT() {
    return resolve(homeRoot(), 'CLAUDE.md');
  },
  /** The operator's own local Claude instructions, listed on the dashboard. */
  get CLAUDE_LOCAL() {
    return resolve(homeRoot(), 'CLAUDE.local.md');
  },
  get USER() {
    return resolve(homeRoot(), 'USER.md');
  },
  get MEMORY() {
    return resolve(FOLDERS.MEMORY, 'index.md');
  },
  get KNOWLEDGE() {
    return resolve(FOLDERS.KNOWLEDGE, 'index.md');
  },
  get FEEDBACK() {
    return resolve(FOLDERS.USER_RAW, 'feedback.md');
  },
  /** What the operator lets leave the machine in a web search: the scout's only facts (notes/brief.ts). */
  get PUBLIC() {
    return resolve(FOLDERS.KNOWLEDGE, 'public.md');
  },
  /** This agent's own Claude subscription, passed by the `agent` shell launcher as `--settings`. */
  get CLAUDE_SUBSCRIPTION() {
    return claudeSubscriptionOf(homeRoot());
  },
  /** Session catalog keyed by sessionId — capture cursor + cross-day resume
   *  tracking. Authoritative for "how far have we captured session X"; itself
   *  reconstructable from day-file block headers (see session-index.ts). */
  get SESSION_INDEX() {
    return resolve(FOLDERS.SESSIONS, 'index.json');
  }
} as const;

/**
 * The identity stack every session starts with, in load order: what the Claude Code
 * bridge (`templates/CLAUDE.md`) `@-imports` after the operating manual. A harness
 * without `@-import` (Codex) injects these same files from its SessionStart hook; the
 * manual itself is not listed because such harnesses read `AGENTS.md` natively.
 */
export const staticContextFiles = (): string[] => [
  FILES.SOUL,
  FILES.IDENTITY,
  FILES.USER,
  FILES.KNOWLEDGE,
  FILES.MEMORY,
  resolve(FOLDERS.PROJECTS, 'TASKS.md')
];

export const KNOWLEDGE = {
  MEMORY_PRUNE_DAYS: 14,
  MAX_TURN_CHARS: 10_000,
  MAX_TEXT_FILE_BYTES: 512 * 1024,
  /** Upstream ceiling on raw URL fetches before sanitization. HTML pages with
   *  inline scripts/styles routinely blow past MAX_TEXT_FILE_BYTES raw but
   *  shrink to a fraction once stripped, so the stored-content cap is checked
   *  post-sanitization; this larger guard just prevents runaway downloads. */
  MAX_URL_FETCH_BYTES: 5 * 1024 * 1024,
  MAX_CHUNK_BYTES: 300 * 1024,
  // Cap on the raw chunk inlined into each compile_next prompt. Observed MCP
  // tool-response cap is ~16K tokens / ~50KB chars. With ~20KB overhead
  // (AGENTS.md ~8KB + USER.md ~2KB + wiki index ~5KB + template boilerplate
  // ~3KB), a 30KB chunk leaves margin under the cap.
  MAX_SESSION_LOG_CHUNK_BYTES: 30 * 1024,
  MAX_INBOX_INLINE_BYTES: 30 * 1024,
  IGNORED_FILES: new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.gitkeep'])
} as const;

export const CONTEXT = {
  /** Hard cap on the per-session `additionalContext` payload (Claude Code's hook limit). */
  MAX_CHARS: 9_500,
  /** Tail of yesterday's session log to inject for continuity. */
  SESSION_TAIL_BYTES: 1_500,
  /** Today's section of `reports/index.md`, injected so the agent sees what was already produced today. */
  REPORTS_BYTES: 1_000,
  /** Pins from `reports/pinned.md` listed by name; the rest are counted. */
  MAX_PINS: 10,
  /** Commits to surface in the recent-git-activity slice. */
  MAX_GIT_LOG_COMMITS: 15,
  /** Bytes a home may load into every session before the banner and the status screen flag it. */
  ALWAYS_LOADED_BUDGET: 100 * 1024
} as const;

/**
 * True once `/agentlayer:init` has been run *here*, keyed on the same home
 * marker (`HOME_MARKER_FILES` inside the data dir) `agentHomePath` walks for.
 *
 * Not SOUL.md: every sibling agent's home carries one, so a SOUL.md test answers
 * "some agent lives here", not "this agent lives here". The home falls back to
 * cwd when the walk finds nothing, so the weaker test hands this agent's reads
 * and writes to whichever brain the shell happened to be standing in.
 */
export function isInitialized(): boolean {
  return isAgentHome(homeRoot());
}
