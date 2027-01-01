/**
 * Status snapshot collector.
 *
 * Reads every surface that makes up "what the agent is right now" — skills, MCP
 * tools, hooks, knowledge wiki, compile state, tasks, loaded context, layered
 * settings, logs — and returns a typed snapshot. Every read is best-effort:
 * a missing or malformed source degrades to a sentinel, never throws, so the
 * screen renders on a half-initialized HOME.
 *
 * Paths in: always via FOLDERS/FILES (@/config). Paths out: callers render
 * through repoRelative()/tildify so absolute machine paths never leak.
 */
import { chosenHost } from '@/hosts/chosen';
import {
  CONTEXT,
  FILES,
  FOLDERS,
  HOME_TIMEZONE,
  listSecretEntries,
  MARKDOWN_URL,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  type SecretEntry,
  TIMEZONE
} from '@/config';
import { contextManifest, type ManifestEntry } from '@/hooks/context';
import { importedStack } from '@/shared/weight';
import { type HistoryState, historyStatus, type LastCommit } from '@/home/history';
import { host, HOSTS } from '@/hosts/registry';
import { RESUME_COMMAND, RESUME_LINE } from '@/hosts/resume';
import { locateSession } from '@/hosts/sessions';
import { EXTRACTORS } from '@/hosts/transcripts';
import { isPending } from '@/knowledge/compile';
import { loadState } from '@/knowledge/state';
import { listInboxFiles } from '@/knowledge/utils';
import { readLedger } from '@/notices/ledger';
import { getUpgradeStatus, type UpgradeState } from '@/upgrade/status';
import { type ChangelogEntry, parseChangelog } from '@/upgrade/version';
import { readCadence } from '@/shared/cadence';
import { localISO, nowISO, nowTime, shiftDate, todayDate } from '@/shared/date';
import { expandTilde } from '@/shared/paths';
import { agentColors, agentDisplayName, agentEmoji } from '@/shared/agent-name';
import type { AgentColors } from '@/shared/persona';
import { CLI_PATH } from '@/shared/naming';
import { routerPlaybooks } from '@/status/playbooks';
import { env, secretStatus } from '@/shared/env';
import {
  composeMetaBox,
  composeMetaRows,
  conversationTextFromLines,
  extractSessionRefs,
  radarSummary,
  type RadarTaskRef
} from './radar-refs';
import { sanitizeHtml } from '@/status/sanitize-html';
import { firstParagraph, listDirs, listMarkdown, MARKDOWN_RE, readText, stripMarkdown } from '@/shared/text';
import { readLive, type LiveSession } from '@/live/live';
import { cachedRootsSync } from '@/responsibilities/load';
import { gatherCards, withoutReplaced } from '@/responsibilities/status';
import type { ResponsibilityCard } from '@/responsibilities/view';
import { viewNow } from '@/heartbeat/tick';
import type { HeartbeatView } from '@/heartbeat/view';
import { heartbeatWords, type HeartbeatWords } from '@/heartbeat/words';
import { buildWork } from '@/work/build';
import type { Work, WorkReport, WorkTask } from '@/work/model';
import { taskOrder } from '@/work/order';
import { stripFrontmatter } from '@/knowledge/utils';
import {
  byLastUpdate,
  goalsView,
  lastUpdate,
  overdue,
  projectLoads,
  queue,
  stale,
  touchedRecently,
  withStatus,
  type GoalsView,
  type ProjectLoad
} from '@/work/views';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { MOD_FEATURES, type ModFeature } from '../../mods/shared/catalog';
import { collectAttentionView } from './attention';
import type { AttentionView } from './attention-data';
import { collectInbox, type Inbox } from './inbox';
import { projectHues, surfaceFiles } from './surfaces';

export interface SettingsLayer {
  label: string;
  path: string;
  present: boolean;
  allow: number;
  deny: number;
  envCount: number;
}

export interface EnvEntry {
  key: string;
  value: string;
  scope: 'user' | 'workspace';
}

export interface PluginRef {
  ref: string;
  marketplace: string;
  sourceType: string;
  sourcePath: string;
}

export interface FacetSize {
  name: string;
  bytes: number;
}

export interface ReportRef {
  /** ISO day the report was filed under in reports/index.md. */
  date: string;
  time: string;
  title: string;
  /** Path relative to <HOME> (e.g. `reports/briefings/...md`); '' if unparsed. */
  href: string;
  skill: string;
  /** clean, findings, critical or draft; '' if absent. */
  status: string;
  /** Category derived from the href path: `briefings` | `plans` | `radar` | `api` | ''. */
  category: string;
  /** When it last changed: filed, or edited since; the Reports page groups by it. */
  updated: { date: string; time: string };
}

/** The most recent radar digest, pre-rendered to HTML for the
 *  Sessions page Radar tab. Null when no radar report exists yet. */
export interface RadarLatest {
  date: string;
  time: string;
  title: string;
  /** HOME-relative path to the source report, e.g. `reports/radar/…md`. */
  href: string;
  /** Report body (frontmatter + trailing stats footer stripped) rendered to
   *  HTML via marked. */
  html: string;
  /** The digest's "N sessions · window · scope" stats line, lifted out of the
   *  body so the dashboard can render it below the footer divider. */
  footer?: string;
  /** Structured per-session rows parsed from the digest body — drives the
   *  Today page's Ongoing feed (time-ago + title, expanding to summary + resume). */
  sessions: RadarSession[];
}

/** One session block parsed out of a radar digest. */
export interface RadarSession {
  title: string;
  /** Relative recency as the digest phrased it, e.g. `10m ago`, `~16h ago`. */
  timeAgo: string;
  summary: string;
  /** `claude --resume <id>` command, or '' when the digest omitted one. */
  resume: string;
  /** Related tasks + plans as raw HTML `.rmeta-row` divs; '' when none. */
  meta: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  custom: boolean;
  /** True when the model may auto-invoke it (no `disable-model-invocation`). */
  auto: boolean;
  /** Playbooks a router skill routes to; empty for a single-purpose skill. */
  playbooks: string[];
}

export interface DbConnectionInfo {
  name: string;
  host: string;
  port: string;
  database: string;
}

export interface ToolInfo {
  name: string;
  description: string;
  /** Configured DB connections — set on the `db_*` tools; drives the dashboard chip + modal. */
  dbConnections?: DbConnectionInfo[];
}

/** One captured working session from raw/sessions/index.json. */
export interface SessionRef {
  id: string;
  /** Day the session started — when it predates lastSeen, the session was
   *  resumed and its briefing describes that older start. */
  firstSeen: string;
  lastSeen: string;
  /** HH:MM of the latest captured block (harvested from the last two
   *  day-files); '' for older sessions. */
  time: string;
  turns: number;
  cwd: string;
  briefing: string;
  /** True when the session opened with a slash command / skill invocation. */
  isCommand: boolean;
}

/** A news headline harvested from a recent briefing report. */
export interface NewsItem {
  /** Briefing day (from the report filename). */
  date: string;
  title: string;
  /** '' when the briefing carried the headline without a link. */
  url: string;
  /** `(Source, Mon D)` annotation following the headline; '' if absent. */
  source: string;
}

export interface LintIssue {
  severity: string;
  text: string;
}

/** The parsed lint report — the last knowledge_lint run. */
export interface LintReport {
  date: string;
  errors: number;
  warnings: number;
  suggestions: number;
  issues: LintIssue[];
  present: boolean;
}

export interface CliEntry {
  cmd: string;
  desc: string;
}

/** One section of the bin CLI HELP text. */
export interface CliSection {
  section: string;
  entries: CliEntry[];
}

/** The agent's rendered identity — parsed best-effort from IDENTITY.md + SOUL.md. */
export interface Persona {
  name: string;
  kind: string;
  vibe: string;
  emoji: string;
  colors: AgentColors;
  /** Avatar path relative to <HOME>; '' when the file doesn't exist. */
  avatar: string;
  bio: string;
  /** Every `## Section` of IDENTITY.md except the ones the header already shows. */
  identitySections: ProfileSection[];
  /** Every `## Section` of SOUL.md as stripped text lines. */
  soulSections: ProfileSection[];
}

export interface FacetInfo {
  name: string;
  description: string;
  bytes: number;
  href: string;
}

export interface ProfileSection {
  title: string;
  lines: string[];
}

/** The operator as the agent knows them — USER.md headline + facet catalog +
 *  the compiled profile facet rendered into sections. */
export interface OperatorInfo {
  name: string;
  timezone: string;
  /** Live machine timezone when it differs from the home timezone; '' when not traveling. */
  currentTimezone: string;
  /** Avatar path relative to <HOME>; '' when the file doesn't exist. */
  avatar: string;
  /** First paragraph of knowledge/user/profile.md; '' when absent. */
  headline: string;
  /** `## Section` blocks of knowledge/user/profile.md, markdown stripped. */
  profileSections: ProfileSection[];
  facets: FacetInfo[];
}

export interface ConceptInfo {
  name: string;
  description: string;
  href: string;
}

export interface Health {
  overdue: number;
  pendingCompiles: number;
  logErrors: number;
  missingImports: number;
  /** Task files that won't parse — invisible everywhere else, so they page here. */
  malformedTasks: number;
  ok: boolean;
}

export type ContextGroup = 'instructions' | 'identity' | 'facets' | 'knowledge' | 'tasks' | 'other';

export interface SessionDay {
  label: string;
  bytes: number;
}

export interface StaticImport {
  label: string;
  bytes: number;
  present: boolean;
  group: ContextGroup;
  /** Which instructions layer this source comes from, when relevant —
   *  user (`~/.claude`), project (HOME), or local (`CLAUDE.local.md`). */
  level?: 'user' | 'project' | 'local';
}

/** A path-scoped coding rule from a `.claude/rules/*.md` file — Claude Code
 *  auto-applies it to files matching the frontmatter `paths` globs. Collected
 *  from both the user (`~/.claude/rules`) and project (`<HOME>/.claude/rules`)
 *  layers for the Brain › Context view. */
export interface RuleEntry {
  /** Filename without the `.md` extension, e.g. `typescript`. */
  name: string;
  level: 'user' | 'project';
  /** Glob patterns from the frontmatter `paths:` list; empty when unscoped. */
  paths: string[];
  bytes: number;
  /** HOME-relative path for project rules (clickable); absolute for user. */
  path: string;
}

export type TaskRef = Pick<
  WorkTask,
  | 'id'
  | 'title'
  | 'priority'
  | 'project'
  | 'status'
  | 'due'
  | 'updated'
  | 'dependsOn'
  | 'blockedBy'
  | 'issue'
  | 'comments'
  | 'path'
>;

export interface HookEntry {
  event: string;
  command: string;
}

export interface ModsInfo {
  features: readonly ModFeature[];
  /** The Claude Code version mods need. */
  floor: string;
  /** The plugin version and local date the notices row last fetched notices: proof the module loads here. */
  lastSeen: { version: string; date: string } | null;
}

export interface SurfaceLink {
  title: string;
  /** Relative to <HOME> (where dashboard.html renders) for same-frame
   *  navigation; absolute when appTab is set. */
  href: string;
  icon: string;
  /** Open in a new tab (through the markdownUrl app template when one is set) instead
   *  of navigating the dashboard frame. */
  appTab: boolean;
}

export interface StatusSnapshot {
  runtime: {
    version: string;
    pluginName: string;
    /** The upgrade as the host this home's sessions open in starts it. */
    upgradeCommand: string;
    /** Whether the home is wired for Codex too. */
    runsCodex: boolean;
    home: string;
    pluginRoot: string;
    timezone: string;
    date: string;
    /** Today as YYYY-MM-DD in TIMEZONE — anchor for due-date grouping. */
    isoDate: string;
    time: string;
    /** Full ISO-8601 with tz offset for the render moment — the client uses it
     *  to compute snapshot age and warn when a sync is overdue. */
    generatedAt: string;
    /** ISO-8601 sync stamp from cadence.json, distinct from the dashboard
     *  re-render that fires on every task mutation. '' before the first sync. */
    lastSync: string;
    /** HOME template baseline from <data-dir>/version.json; null on a pre-feature
     *  or uninitialized home. */
    baselineVersion: string | null;
    /** The version an upgrade brings the home to. */
    upgradeTarget: string;
    /** Local upgrade signal: `current` | `pending` | `onboard`. See version.ts. */
    upgradeState: UpgradeState;
    /** Released versions in `(baseline, installed]` per the CHANGELOG. */
    releasesBehind: number;
    history: { state: HistoryState; gitDir: string | null; lastCommit: LastCommit | null };
  };
  persona: Persona;
  /** Every responsibility as the one view model draws it, in lane order. */
  responsibilities: ResponsibilityCard[];
  /** The heartbeat's view as of this build, and where the page loads the one each tick writes, relative to the home. */
  heartbeat: { view: HeartbeatView; script: string; words: HeartbeatWords };
  /** The sessions in this home open now, as their own hooks last said. */
  live: LiveSession[];
  operator: OperatorInfo;
  /** URL template for opening files in an app, `{path}` = encoded abs path; empty for plain `file://` links.
   *  Configurable via the MARKDOWN_URL env var (settings.local.json `env`). */
  markdownUrl: string;
  /** Hues set in project READMEs (`hue:`), keyed by project; a project without one hashes its name. */
  projectHues: Record<string, number>;
  /** Convention-discovered standalone pages: the HOME-root roadmap.html, then
   *  each project's dashboard.html. Empty renders nothing. */
  surfaces: SurfaceLink[];
  /** Reports listed in reports/pinned.md, in file order; missing files drop out. */
  pinned: SurfaceLink[];
  skills: { count: number; details: SkillInfo[] };
  mcp: { toolCount: number; toolDetails: ToolInfo[] };
  /** The goal blocks in projects/TASKS.md, as the work model reads them. */
  goals: GoalsView;
  /** The one-line theme of the open tasks from projects/TASKS.md, beside the goals; null until one is written. */
  tasksSummary: Work['tasksSummary'];
  /** `## Active Threads` bullets from memory/index.md, markdown stripped. */
  memoryThreads: string[];
  /** `## Recent Decisions` bullets from memory/index.md, markdown stripped. */
  memoryDecisions: string[];
  /** `## Learnings` bullets from memory/index.md, markdown stripped. */
  memoryLearnings: string[];
  /** `## Pending` bullets from memory/index.md, markdown stripped. */
  memoryPending: string[];
  /** Transient daily memory files, newest first, with manifest summaries. */
  memoryDailyFiles: Array<{ name: string; href: string; summary: string }>;
  /** Recent captured sessions (last 30 days), newest first. */
  sessions: SessionRef[];
  /** Headlines from the most recent briefing reports, newest first. */
  news: NewsItem[];
  /** Last knowledge-lint run, parsed from its report. */
  lint: LintReport;
  /** The bin CLI's HELP text, parsed into sections. */
  cli: CliSection[];
  hooks: { count: number; entries: HookEntry[] };
  mods: ModsInfo;
  knowledge: {
    concepts: number;
    /** Concepts joined with their one-line descriptions from knowledge/index.md. */
    conceptDetails: ConceptInfo[];
    facets: FacetSize[];
    memoryDaily: number;
    memoryIndexBytes: number;
    activeThreads: number;
    learnings: number;
    inboxItems: number;
    feedbackBytes: number;
    totalBytes: number;
    sessionsWeek: SessionDay[];
  };
  compile: {
    ingested: number;
    sessionFiles: number;
    pending: number;
    lastCompiled: string | null;
    totalCostUsd: number;
  };
  tasks: {
    active: number;
    blocked: number;
    stale: number;
    overdue: number;
    projects: number;
    byProject: ProjectLoad[];
    overdueList: TaskRef[];
    staleList: TaskRef[];
    activeList: TaskRef[];
    /** Every open/active/blocked task — the dashboard derives agenda groups. */
    queue: TaskRef[];
    /** Any task (any status) whose `updated:` is today — the activity trail. */
    touchedToday: TaskRef[];
    /** Task id → relative path across every task (live + archived) — lets the
     *  renderer turn `depends on` ids into links to the task file. */
    pathById: Record<string, string>;
    /** Task files whose frontmatter won't parse — absent from every list above,
     *  so they're surfaced rather than silently missing. */
    malformed: string[];
  };
  context: {
    staticImports: StaticImport[];
    staticBytes: number;
    /** What the session banner weighs against the budget: the bridge, every import it follows, and the unscoped rules. */
    alwaysLoadedBytes: number;
    alwaysLoadedBudget: number;
    dynamic: { date: string; entries: ManifestEntry[]; bytes: number };
    /** Path-scoped coding rules (user + project), newest layer last. */
    rules: RuleEntry[];
  };
  settings: {
    layers: SettingsLayer[];
    allow: number;
    deny: number;
    env: EnvEntry[];
    secrets: SecretEntry[];
    enabledPlugins: string[];
    plugin: PluginRef | null;
  };
  logs: {
    path: string;
    bytes: number;
    warnings: number;
    errors: number;
    totalWarnings: number;
    totalErrors: number;
    lastError: string | null;
    /** Last slice of app.log (credential URLs masked) for the Logs tab. */
    tail: string;
  };
  reports: ReportRef[];
  reportsTotal: number;
  radarLatest: RadarLatest | null;
  /** The home attention view: the dashboard's Today tab, and the attention-data block it embeds. */
  attention: AttentionView;
  /** The proposals and notes showing now, the Today tab's Inbox. */
  inbox: Inbox;
  /** Parsed CHANGELOG.md entries (newest first) for the System → Changelog tab. */
  changelog: ChangelogEntry[];
  health: Health;
}

const SECRET_KEY_RE = new RegExp(
  `(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|PRIVATE|OAUTH|SESSION|DB_URL|DB_URI|DATABASE|DSN|CONN|MCP_DB|AGENT_DB)`,
  'i'
);
/** A connection string with embedded credentials — `scheme://user:pass@host`.
 *  Caught by value so DB URLs are masked regardless of their env-var name. */
const CRED_URL_RE = /:\/\/[^\s:@/]+:[^\s@/]+@/;

/** Count entries in a directory matching a predicate; 0 if the dir is absent. */
const countDir = (dir: string, predicate: (name: string) => boolean): number => {
  try {
    return readdirSync(dir).filter(predicate).length;
  } catch {
    return 0;
  }
};

const readJson = <T>(path: string): T | null => {
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch {
    return null;
  }
};

const safeBytes = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/** Mask a secret value, preserving the last 4 chars when long enough to help
 *  identify which credential it is without exposing it. */
const maskValue = (value: string): string => (value.length > 8 ? `••••${value.slice(-4)}` : '••••••');

/** First sentence of a description, capped — card-sized summaries. */
const firstSentence = (text: string, max = 160): string => {
  const sentence = text.split(/(?<=\.)\s/)[0] ?? text;
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
};

/** Description + auto-invocation flag from a SKILL.md's YAML frontmatter.
 *  Descriptions handle both single-line values and folded/literal blocks
 *  (`description: >` followed by indented lines). */
const skillMeta = (skillDir: string): { description: string; auto: boolean; playbooks: string[] } => {
  try {
    const raw = readText(resolve(skillDir, 'SKILL.md'));
    const auto = !/^disable-model-invocation:\s*true/m.test(raw);
    const playbooks = routerPlaybooks(raw);
    const lines = raw.split('\n');
    const start = lines.findIndex((line) => line.startsWith('description:'));
    if (start === -1) return { description: '', auto, playbooks };
    const inline = lines[start].slice('description:'.length).trim();
    if (inline && !/^[>|][+-]?$/.test(inline)) return { description: firstSentence(inline), auto, playbooks };
    const block: string[] = [];
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (!/^\s+\S/.test(line)) break;
      block.push(line.trim());
    }
    return { description: firstSentence(block.join(' ')), auto, playbooks };
  } catch {
    return { description: '', auto: false, playbooks: [] };
  }
};

const collectSkills = (): StatusSnapshot['skills'] => {
  const hasSkill = (base: string) => (name: string) => existsSync(resolve(base, name, 'SKILL.md'));
  const skillInfos = (base: string, custom: boolean): SkillInfo[] =>
    listDirs(base)
      .filter(hasSkill(base))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, ...skillMeta(resolve(base, name)), custom }));
  const plugin = skillInfos(resolve(FOLDERS.ROOT, 'skills'), false);
  const customs = skillInfos(resolve(FOLDERS.HOME, '.claude', 'skills'), true);
  const details = [...plugin, ...customs];
  return { count: details.length, details };
};

const collectMcp = async (): Promise<StatusSnapshot['mcp']> => {
  const toolDetails = await collectMcpTools();
  return { toolCount: toolDetails.length, toolDetails };
};

/**
 * Authoritative tool list: the same registry server.ts registers from. Imported lazily, since
 * the registry reaches this module back through the status tools, and server.ts itself can't be
 * imported (its top-level `server.connect()` would start a server).
 */
const collectMcpTools = async (): Promise<ToolInfo[]> => {
  try {
    const [{ TOOLS }, database] = await Promise.all([import('@/tools'), import('@/database/query')]);
    const databaseTools = new Set(database.tools.map((tool) => tool.name));
    // A stored connection isn't read here: the page is drawn by hooks and background runs, where a store's dialog
    // would hold them.
    const unread = new Map(
      secretStatus().flatMap(({ name, location, problem }) =>
        location !== 'file' ? [[name, '(in the secret store)']] : problem ? [[name, '(broken line)']] : []
      )
    );
    const dbConnections = database.discoverConnections().map((conn) => {
      const placeholder = unread.get(conn.envKey);
      return {
        name: conn.name,
        ...(placeholder
          ? { host: placeholder, port: '', database: '' }
          : database.safeConnectionInfo(env(conn.envKey) ?? ''))
      };
    });
    return TOOLS.map((tool) => ({
      name: tool.name,
      description: firstSentence(tool.description),
      ...(databaseTools.has(tool.name) ? { dbConnections } : {})
    })).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
};

interface HookConfig {
  hooks?: Array<{ command?: string }>;
}

/** Reduce a hook command to a readable `cli.ts <verb>` summary. */
const summarizeHookCommand = (command: string): string => {
  const match = command.match(/src\/cli\.ts"?\s+([a-z-]+(?:\s+--?[a-z-]+=?\S*)?)/);
  return match ? `cli.ts ${match[1]}` : command.split(/\s+/).slice(0, 3).join(' ');
};

const collectHooks = (): StatusSnapshot['hooks'] => {
  const parsed = readJson<{ hooks?: Record<string, HookConfig[]> }>(resolve(FOLDERS.ROOT, 'hooks', 'claude.json'));
  const hookMap = parsed?.hooks ?? {};
  const entries: HookEntry[] = Object.keys(hookMap).map((event) => {
    const command = hookMap[event]?.[0]?.hooks?.[0]?.command ?? '';
    return { event, command: command ? summarizeHookCommand(command) : '—' };
  });
  return { count: entries.length, entries };
};

const collectMods = (): ModsInfo => ({
  features: MOD_FEATURES,
  floor: host('claude').floor.version,
  lastSeen: readLedger().row ?? null
});

/** Recursively sum the bytes of every markdown file under a directory. */
const treeBytes = (dir: string): number => {
  try {
    return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) return sum + treeBytes(full);
      return MARKDOWN_RE.test(entry.name) ? sum + safeBytes(full) : sum;
    }, 0);
  } catch {
    return 0;
  }
};

/** Non-empty lines under a `## Heading` (prefix match, or a pattern over the whole line), until the next `##`. */
const sectionLines = (file: string, heading: string | RegExp): string[] => {
  try {
    const lines = readText(file).split('\n');
    const isHeading = (line: string): boolean =>
      typeof heading === 'string' ? line.trim().startsWith(`## ${heading}`) : heading.test(line.trim());
    const start = lines.findIndex(isHeading);
    if (start === -1) return [];
    const collected: string[] = [];
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (/^## /.test(line)) break;
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('<!--')) collected.push(trimmed);
    }
    return collected;
  } catch {
    return [];
  }
};

/** `- ` bullet texts under a `## Heading`. */
const bulletsUnder = (file: string, heading: string): string[] =>
  sectionLines(file, heading)
    .filter((line) => /^[-*] /.test(line))
    .map((line) => line.replace(/^[-*] /, ''));

/** Count `- ` bullet lines under a `## Heading` in a markdown file. */
const countBulletsUnder = (file: string, heading: string): number => bulletsUnder(file, heading).length;

/** Byte size of each of the last 7 days' session transcripts (oldest first). */
const collectSessionsWeek = (today: string): SessionDay[] =>
  Array.from({ length: 7 }, (_unused, offset) => {
    const iso = shiftDate(today, offset - 6);
    const label = new Date(iso).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
    return { label, bytes: safeBytes(resolve(FOLDERS.SESSIONS, `${iso}.md`)) };
  });

const collectKnowledge = (today: string): StatusSnapshot['knowledge'] => {
  const conceptNames = listMarkdown(FOLDERS.CONCEPTS, (name) => name === 'index.md').map((name) =>
    name.replace(MARKDOWN_RE, '')
  );
  const facets = listMarkdown(FOLDERS.USER_KNOWLEDGE).map((name) => ({
    name: name.replace(MARKDOWN_RE, ''),
    bytes: safeBytes(resolve(FOLDERS.USER_KNOWLEDGE, name))
  }));
  const conceptDescriptions = wikiIndexDescriptions('concepts');
  return {
    concepts: conceptNames.length,
    conceptDetails: conceptNames.map((name) => ({
      name,
      description: conceptDescriptions.get(name) ?? '',
      href: `knowledge/concepts/${name}.md`
    })),
    facets,
    memoryDaily: countDir(FOLDERS.MEMORY, (name) => /^\d{4}-\d{2}-\d{2}.*\.md$/.test(name)),
    memoryIndexBytes: safeBytes(FILES.MEMORY),
    activeThreads: countBulletsUnder(FILES.MEMORY, 'Active Threads'),
    learnings: countBulletsUnder(FILES.MEMORY, 'Learnings'),
    inboxItems: listInboxFiles().length,
    feedbackBytes: safeBytes(FILES.FEEDBACK),
    sessionsWeek: collectSessionsWeek(today),
    // Curated wiki only — concepts + facets + memory + index. Excludes
    // raw/sessions transcripts, which dwarf the wiki and aren't "knowledge".
    totalBytes:
      treeBytes(FOLDERS.CONCEPTS) +
      treeBytes(FOLDERS.USER_KNOWLEDGE) +
      treeBytes(FOLDERS.MEMORY) +
      safeBytes(FILES.KNOWLEDGE)
  };
};

const collectCompile = async (): Promise<StatusSnapshot['compile']> => {
  const state = await loadState();
  const entries = Object.values(state.ingested);
  const lastCompiled =
    entries
      .map((entry) => entry.compiled_at)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
  const totalCostUsd = entries.reduce((sum, entry) => sum + (entry.cost_usd ?? 0), 0);
  const days = listMarkdown(FOLDERS.SESSIONS, (name) => !/^\d{4}-\d{2}-\d{2}\.md$/.test(name));
  const waiting = await Promise.all(
    days.map((name) => {
      const path = resolve(FOLDERS.SESSIONS, name);
      const entry = state.ingested[name];
      // The compiler reads and hashes a file to decide. A rebuild is too frequent for that on every day, so one still at
      // its compiled size is taken as done.
      const isUntouched = entry && !state.partial[name] && (entry.bytes === undefined || entry.bytes === safeBytes(path));
      // A day that can't be read now, such as one still in the cloud, is waiting too.
      return !isUntouched && isPending(path, state).catch(() => true);
    })
  );
  const pending = waiting.filter(Boolean).length;
  return {
    ingested: days.length - pending,
    sessionFiles: days.length,
    pending,
    lastCompiled,
    totalCostUsd
  };
};

const collectTasks = (work: Work, today: string): StatusSnapshot['tasks'] => {
  const active = withStatus(work, 'active').toSorted(taskOrder);
  const late = overdue(work, today).toSorted(taskOrder);
  const idle = stale(work, today).toSorted(taskOrder);
  return {
    active: active.length,
    blocked: withStatus(work, 'blocked').length,
    stale: idle.length,
    overdue: late.length,
    projects: work.projects.length,
    byProject: projectLoads(work),
    overdueList: late,
    staleList: idle,
    activeList: active,
    queue: queue(work),
    touchedToday: touchedRecently(work, today).toSorted(taskOrder),
    pathById: Object.fromEntries(work.tasks.map((task) => [task.id, task.path])),
    malformed: work.malformed
  };
};

/** Classify a static-context source into a group for the segmented bar. */
const classifyImport = (label: string): ContextGroup => {
  if (/(CLAUDE(\.local)?|AGENTS)\.md$/.test(label)) return 'instructions';
  if (/knowledge\/user\//.test(label)) return 'facets';
  if (/^(SOUL|IDENTITY|USER)\.md$/.test(label)) return 'identity';
  if (/index\.md$/.test(label)) return 'knowledge';
  if (/TASKS\.md$/.test(label)) return 'tasks';
  return 'other';
};

const collectContext = async (): Promise<StatusSnapshot['context']> => {
  // The bridge carries the @-import chain. Imports resolve relative to the importing file, so
  // labels are re-expressed HOME-relative for display (`../SOUL.md` → `SOUL.md`).
  const source = existsSync(FILES.CLAUDE) ? FILES.CLAUDE : undefined;
  let labels: string[] = [];
  try {
    labels = source
      ? readText(source)
          .split('\n')
          .map((line) => line.match(/^@(\S+)/)?.[1])
          .filter((value): value is string => Boolean(value))
          .map((label) => {
            const target = resolve(dirname(source), expandTilde(label));
            const rel = relative(FOLDERS.HOME, target);
            return rel.startsWith('..') || isAbsolute(rel) ? target : rel.split(sep).join('/');
          })
      : [];
  } catch {
    labels = [];
  }

  // Claude Code loads instructions at the user (~/.claude) and project levels *before*
  // the project file's @-imports — surface them as instruction sources. AGENTS.md itself
  // arrives through the import chain above.
  const claudeChain: Array<{ label: string; path: string; level: StaticImport['level'] }> = [
    {
      label: '~/.claude/CLAUDE.md',
      path: resolve(homedir(), '.claude', 'CLAUDE.md'),
      level: 'user'
    },
    { label: '.claude/CLAUDE.md', path: FILES.CLAUDE, level: 'project' },
    { label: 'CLAUDE.md', path: FILES.CLAUDE_ROOT, level: 'project' },
    { label: 'CLAUDE.local.md', path: FILES.CLAUDE_LOCAL, level: 'local' }
  ];
  const claudeImports: StaticImport[] = claudeChain
    .filter((entry) => existsSync(entry.path))
    .map((entry) => ({
      label: entry.label,
      bytes: safeBytes(entry.path),
      present: true,
      group: 'instructions' as const,
      level: entry.level
    }));

  const atImports: StaticImport[] = labels.map((label) => {
    const bytes = safeBytes(resolve(FOLDERS.HOME, label));
    return { label, bytes, present: bytes > 0, group: classifyImport(label) };
  });

  const staticImports = [...claudeImports, ...atImports];
  const staticBytes = staticImports.reduce((sum, item) => sum + item.bytes, 0);

  const dynamic = await contextManifest().catch(() => ({
    date: '',
    entries: [] as ManifestEntry[],
    bytes: 0
  }));

  return {
    staticImports,
    staticBytes,
    alwaysLoadedBytes: importedStack().total,
    alwaysLoadedBudget: CONTEXT.ALWAYS_LOADED_BUDGET,
    dynamic,
    rules: collectRules()
  };
};

/** Pull the `paths:` glob list out of a rule file's YAML frontmatter. Hand-rolled
 *  rather than a YAML dep: the only shape we read is a `paths:` block of quoted
 *  `- "glob"` items between the leading `---` fences. */
const parseRulePaths = (raw: string): string[] => {
  const match = raw.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return [];
  const lines = match[1].split('\n');
  const start = lines.findIndex((line) => /^paths:/.test(line));
  if (start === -1) return [];
  const paths: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const item = lines[i].match(/^\s+-\s+(.+?)\s*$/);
    if (!item) break;
    paths.push(item[1].replace(/^["']|["']$/g, ''));
  }
  return paths;
};

/** Read the path-scoped coding rules from a `.claude/rules` directory. */
const collectRulesFrom = (dir: string, level: RuleEntry['level']): RuleEntry[] => {
  try {
    return readdirSync(dir)
      .filter((name) => MARKDOWN_RE.test(name))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => {
        const path = resolve(dir, name);
        return {
          name: name.replace(MARKDOWN_RE, ''),
          level,
          paths: parseRulePaths(readText(path)),
          bytes: safeBytes(path),
          path: level === 'project' ? relative(FOLDERS.HOME, path) : path
        };
      });
  } catch {
    return [];
  }
};

/** User rules first (they load before project rules), then project rules. */
const collectRules = (): RuleEntry[] => [
  ...collectRulesFrom(resolve(homedir(), '.claude', 'rules'), 'user'),
  ...collectRulesFrom(resolve(FOLDERS.HOME, '.claude', 'rules'), 'project')
];

const collectSettings = (): StatusSnapshot['settings'] => {
  const blank = { present: false, allow: 0, deny: 0, envCount: 0 };
  const layerDefs: SettingsLayer[] = [
    { label: 'user', path: resolve(homedir(), '.claude', 'settings.json'), ...blank },
    { label: 'project', path: resolve(FOLDERS.HOME, '.claude', 'settings.json'), ...blank },
    { label: 'local', path: resolve(FOLDERS.HOME, '.claude', 'settings.local.json'), ...blank }
  ];

  interface MarketplaceSource {
    source?: { source?: string; path?: string };
  }
  interface SettingsShape {
    permissions?: { allow?: string[]; deny?: string[] };
    env?: Record<string, string>;
    enabledPlugins?: Record<string, boolean>;
    extraKnownMarketplaces?: Record<string, MarketplaceSource>;
  }

  const env = new Map<string, { value: string; scope: EnvEntry['scope'] }>();
  const enabledPlugins = new Set<string>();
  const marketplaces: Record<string, MarketplaceSource> = {};
  let allow = 0;
  let deny = 0;

  const layers = layerDefs.map((layer) => {
    const parsed = readJson<SettingsShape>(layer.path);
    if (!parsed) return layer;
    const scope: EnvEntry['scope'] = layer.label === 'user' ? 'user' : 'workspace';
    const layerAllow = parsed.permissions?.allow?.length ?? 0;
    const layerDeny = parsed.permissions?.deny?.length ?? 0;
    allow += layerAllow;
    deny += layerDeny;
    Object.entries(parsed.env ?? {}).forEach(([key, value]) => env.set(key, { value, scope }));
    Object.entries(parsed.enabledPlugins ?? {}).forEach(([name, on]) => on && enabledPlugins.add(name));
    Object.assign(marketplaces, parsed.extraKnownMarketplaces ?? {});
    return {
      ...layer,
      present: true,
      allow: layerAllow,
      deny: layerDeny,
      envCount: Object.keys(parsed.env ?? {}).length
    };
  });

  const redactedEnv: EnvEntry[] = [...env.entries()].map(([key, entry]) => ({
    key,
    value: SECRET_KEY_RE.test(key) || CRED_URL_RE.test(entry.value) ? maskValue(entry.value) : entry.value,
    scope: entry.scope
  }));

  // Always surface AGENT_HOME so its meaning is discoverable even when unset
  // (it then falls back to the launch cwd). Empty value renders as "not set".
  if (!redactedEnv.some((entry) => entry.key === 'AGENT_HOME')) {
    redactedEnv.unshift({ key: 'AGENT_HOME', value: '', scope: 'user' });
  }

  // Resolve the current plugin's enabled ref + its marketplace source.
  const ref = [...enabledPlugins].find((name) => name.startsWith(`${PLUGIN_NAME}@`));
  const marketplace = ref?.split('@')[1] ?? '';
  const source = marketplaces[marketplace]?.source;
  const plugin: PluginRef | null = ref
    ? {
        ref,
        marketplace,
        sourceType: source?.source ?? 'unknown',
        sourcePath: source?.path ?? ''
      }
    : null;

  return {
    layers,
    allow,
    deny,
    env: redactedEnv,
    secrets: listSecretEntries(),
    enabledPlugins: [...enabledPlugins],
    plugin
  };
};

// Anchor on the level field (right after the ISO-UTC timestamp) so a "WARN"/
// "ERROR" substring inside a message body never inflates the count.
const LEVEL_RE = /^\S+Z (WARN|ERROR) /;

/** Bytes of app.log surfaced in the System → Logs tab. */
const LOG_TAIL_BYTES = 100_000;

const collectLogs = (): StatusSnapshot['logs'] => {
  const path = resolve(FOLDERS.LOGS, 'app.log');
  let bytes = 0;
  let warnings = 0;
  let errors = 0;
  let totalWarnings = 0;
  let totalErrors = 0;
  let lastError: string | null = null;
  let tail = '';
  try {
    bytes = statSync(path).size;
    const dayStart = Date.parse(localISO(todayDate(), '00:00'));
    const content = readFileSync(path, 'utf-8');
    for (const line of content.split('\n')) {
      const level = line.match(LEVEL_RE)?.[1];
      if (!level) continue;
      const isToday = Date.parse(line.slice(0, line.indexOf(' '))) >= dayStart;
      if (level === 'WARN') {
        totalWarnings += 1;
        if (isToday) warnings += 1;
      } else {
        totalErrors += 1;
        if (isToday) errors += 1;
        lastError = line.replace(LEVEL_RE, '').slice(0, 80);
      }
    }
    const slice = content.slice(-LOG_TAIL_BYTES);
    // Start at a line boundary and mask any credentialed URLs defensively.
    tail = slice.slice(slice.indexOf('\n') + 1).replace(/:\/\/[^\s:@/]+:[^\s@/]+@/g, '://••••:••••@');
  } catch {
    // no log yet
  }
  return {
    path,
    bytes,
    warnings,
    errors,
    totalWarnings,
    totalErrors,
    lastError,
    tail
  };
};

// ── identity parsing (IDENTITY.md / SOUL.md / USER.md — all best-effort) ──

/** Value of a `**Label:** value` bullet anywhere in a markdown file. */
export const boldField = (file: string, label: string): string => {
  try {
    return (
      readText(file)
        .match(new RegExp(`\\*\\*${label}:\\*\\*[ \\t]*(.+)$`, 'm'))?.[1]
        ?.trim() ?? ''
    );
  } catch {
    return '';
  }
};

/**
 * The operator's GitHub login from USER.md: the field's first word, so a note after it is ignored.
 */
export const operatorGithubLogin = (): string =>
  boldField(FILES.USER, 'GitHub login').replace(/[`*@]/g, '').split(/\s+/)[0] ?? '';

/** First markdown image path in a file, kept only if it exists under HOME. */
const firstImage = (file: string): string => {
  try {
    const path = readText(file).match(/!\[[^\]]*\]\(([^)]+)\)/)?.[1] ?? '';
    return path && existsSync(resolve(FOLDERS.HOME, path)) ? path : '';
  } catch {
    return '';
  }
};

/** Paragraph text (non-bullet lines) under a `## Heading`, joined. */
const sectionText = (file: string, heading: string): string =>
  stripMarkdown(
    sectionLines(file, heading)
      .filter((line) => !/^[-*>!]/.test(line) && !line.startsWith('_('))
      .join(' ')
  );

/** `- [[prefix/name]] — description` entries from knowledge/index.md. */
const wikiIndexDescriptions = (prefix: string): Map<string, string> => {
  const map = new Map<string, string>();
  try {
    const re = new RegExp(`^- \\[\\[${prefix}/([^\\]]+)\\]\\]\\s*—\\s*(.+)$`, 'gm');
    for (const match of readText(FILES.KNOWLEDGE).matchAll(re)) {
      map.set(match[1], stripMarkdown(match[2]));
    }
  } catch {
    // no wiki index yet
  }
  return map;
};

// Rendered in the persona header (name/kind/vibe chips + bio), so their
// sections would only duplicate it below.
const PERSONA_HEAD_SECTIONS = new Set(['Who', 'Short Bio']);

const collectPersona = (): Persona => ({
  name: agentDisplayName(),
  kind: stripMarkdown(boldField(FILES.IDENTITY, 'Kind')),
  // Forks word the tagline field differently (Vibe, Register, ...).
  vibe: stripMarkdown(boldField(FILES.IDENTITY, 'Vibe') || boldField(FILES.IDENTITY, 'Register')),
  emoji: agentEmoji(),
  colors: agentColors(),
  avatar: firstImage(FILES.IDENTITY),
  bio: sectionText(FILES.IDENTITY, 'Short Bio'),
  identitySections: mdSections(FILES.IDENTITY).filter((section) => !PERSONA_HEAD_SECTIONS.has(section.title)),
  soulSections: mdSections(FILES.SOUL)
});

/** Sections that are link farms or provenance, not profile content. */
const PROFILE_SKIP_SECTIONS = new Set(['See Also', 'Deep Dive', 'Sources']);
const PROFILE_SECTION_LINES = 12;

/** Every `## Section` of a markdown file as stripped text lines. */
const mdSections = (file: string): ProfileSection[] => {
  try {
    const lines = readText(file).split('\n');
    const sections: ProfileSection[] = [];
    let current: ProfileSection | null = null;
    for (const line of lines) {
      const heading = line.match(/^## (.+)$/);
      if (heading) {
        current = { title: heading[1].trim(), lines: [] };
        sections.push(current);
        continue;
      }
      const trimmed = line.trim();
      if (!current || !trimmed || trimmed.startsWith('![') || trimmed.startsWith('<!--')) continue;
      if (current.lines.length < PROFILE_SECTION_LINES) {
        // Keep web links recoverable: `[text](http…)` → `text (http…)` so the
        // renderer can linkify them after the markdown strip.
        const linksKept = trimmed.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)');
        current.lines.push(stripMarkdown(linksKept.replace(/^[-*] /, '')));
      }
    }
    return sections.filter((section) => section.lines.length && !PROFILE_SKIP_SECTIONS.has(section.title));
  } catch {
    return [];
  }
};

const collectOperatorInfo = (facetSizes: FacetSize[]): OperatorInfo => {
  const descriptions = wikiIndexDescriptions('user');
  const profilePath = resolve(FOLDERS.USER_KNOWLEDGE, 'profile.md');
  return {
    name: boldField(FILES.USER, 'Name'),
    timezone:
      stripMarkdown(boldField(FILES.USER, 'Home timezone') || boldField(FILES.USER, 'Timezone')).split(/\s+/)[0] ?? '',
    currentTimezone: HOME_TIMEZONE && HOME_TIMEZONE !== TIMEZONE ? TIMEZONE : '',
    avatar: firstImage(FILES.USER),
    headline: firstParagraph(profilePath),
    profileSections: mdSections(profilePath),
    facets: facetSizes.map((facet) => ({
      name: facet.name,
      description: descriptions.get(facet.name) ?? '',
      bytes: facet.bytes,
      href: `knowledge/user/${facet.name}.md`
    }))
  };
};

/** Strip harness boilerplate from captured briefings: injected XML-ish tags
 *  (`<command-message>` etc.) and the local-command caveat preamble. Briefings
 *  are pre-truncated in the index, so the caveat may be cut mid-sentence —
 *  strip greedily and let the renderer show a fallback when nothing remains.
 *  Whitespace collapses first so the caveat regex can't be split by newlines. */
const cleanBriefing = (text: string): string =>
  text
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/Caveat: The messages below.*?(unless the user explicitly asks you to\.|$)/i, ' ')
    .trim();

const MAX_SESSIONS = 60;
const SESSION_WINDOW_DAYS = 30;

interface SessionIndexRecord {
  first_seen?: string;
  last_seen?: string;
  cwd?: string;
  captured_turns?: number;
  briefing?: string;
}

/** Command sessions: render `/name args` from the captured invocation tags
 *  instead of the stripped tag soup ("agentlayer:sync /agentlayer:sync"). */
const commandBriefing = (raw: string): string => {
  const name = raw.match(/<command-name>([^<]*)</)?.[1]?.trim();
  const message = raw.match(/<command-message>([^<]*)</)?.[1]?.trim();
  const command = name || (message ? `/${message}` : '');
  if (!command) return cleanBriefing(raw);
  const args = raw.match(/<command-args>([^<]*)</)?.[1]?.trim();
  return [command, args].filter(Boolean).join(' ');
};

/** `sessionId → HH:MM` of each session's latest captured block, harvested from
 *  the given day-files (oldest first, so newer blocks win). */
const BLOCK_TIME_RE = /^### (?:Session|Pre-Compact) \((\d{2}:\d{2})\) \[([0-9a-fA-F-]+)\]/gm;

const collectBlockTimes = (days: string[]): Map<string, string> => {
  const times = new Map<string, string>();
  for (const day of days) {
    try {
      const content = readFileSync(resolve(FOLDERS.SESSIONS, `${day}.md`), 'utf-8');
      for (const match of content.matchAll(BLOCK_TIME_RE)) {
        times.set(match[2], match[1]);
      }
    } catch {
      // no transcript captured that day
    }
  }
  return times;
};

const collectSessions = (today: string): SessionRef[] => {
  const parsed = readJson<{ sessions?: Record<string, SessionIndexRecord> }>(FILES.SESSION_INDEX);
  const cutoff = shiftDate(today, -SESSION_WINDOW_DAYS);
  const blockTimes = collectBlockTimes([shiftDate(today, -1), today]);
  return Object.entries(parsed?.sessions ?? {})
    .map(([id, record]) => {
      const raw = (record.briefing ?? '').trim();
      const isCommand = raw.startsWith('<command-') || raw.startsWith('/');
      return {
        id,
        firstSeen: record.first_seen ?? '',
        lastSeen: record.last_seen ?? record.first_seen ?? '',
        time: blockTimes.get(id) ?? '',
        turns: record.captured_turns ?? 0,
        cwd: record.cwd ?? '',
        briefing: isCommand ? commandBriefing(raw) : cleanBriefing(raw),
        isCommand
      };
    })
    .filter((session) => session.lastSeen >= cutoff)
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || b.id.localeCompare(a.id))
    .slice(0, MAX_SESSIONS);
};

// ── news / lint / cli ─────────────────────────────────────────────────

const NEWS_BRIEFINGS = 15;
const MAX_NEWS = 30;
/** `[Title](http://…)` optionally followed by a `(Source, date)` annotation. */
const NEWS_LINK_RE = /\[([^\]]+)\]\((https?:[^)]+)\)\s*(?:\(([^)]+)\))?/;
/** Bullet with a bold, link-less headline — `- ☪️ **Headline** (Source, date)`. */
const NEWS_BOLD_RE = /^\s*[-•*]\s*(?:\S+\s+)?\*\*([^*]+)\*\*\s*(?:\(([^)]+)\))?/;
/** Trailing parens longer than this are prose, not a `(Source, date)` tag. */
const MAX_SOURCE = 48;

/** Harvest headlines from the News/Signals sections of the most recent
 *  briefing reports — markdown-linked ones and bold link-less ones alike.
 *  Deduped by URL/title, newest briefing first. */
const collectNews = (): NewsItem[] => {
  const dir = resolve(FOLDERS.REPORTS, 'briefings');
  const files = listMarkdown(dir)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, NEWS_BRIEFINGS);
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const name of files) {
    const date = name.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? '';
    let inNews = false;
    let content = '';
    try {
      content = readFileSync(resolve(dir, name), 'utf-8');
    } catch {
      continue;
    }
    for (const line of content.split('\n')) {
      if (/📰|🌐/.test(line)) {
        // The marker line itself may carry an inline headline — keep scanning.
        inNews = true;
      } else if (/^(\*\*)?\p{Extended_Pictographic}/u.test(line.trim()) || /^#{1,3} /.test(line)) {
        // Any other section marker, an emoji or a heading, ends the news block.
        inNews = false;
        continue;
      }
      if (!inNews) continue;
      const linked = line.match(NEWS_LINK_RE);
      if (linked) {
        if (seen.has(linked[2])) continue;
        seen.add(linked[2]);
        items.push({ date, title: stripMarkdown(linked[1]), url: linked[2], source: linked[3] ?? '' });
        continue;
      }
      const bold = line.match(NEWS_BOLD_RE);
      if (!bold) continue;
      const title = stripMarkdown(bold[1]);
      if (seen.has(title)) continue;
      seen.add(title);
      const source = bold[2] && bold[2].length <= MAX_SOURCE ? bold[2] : '';
      items.push({ date, title, url: '', source });
    }
  }
  return items.slice(0, MAX_NEWS);
};

/** Parse the lint report (written by knowledge_lint) into counts + issues. */
const collectLint = (): LintReport => {
  const empty: LintReport = { date: '', errors: 0, warnings: 0, suggestions: 0, issues: [], present: false };
  let content = '';
  try {
    content = readFileSync(FILES.LINT, 'utf-8');
  } catch {
    return empty;
  }
  const count = (label: string) => parseInt(content.match(new RegExp(`- ${label}: (\\d+)`))?.[1] ?? '0', 10);
  const issues = [...content.matchAll(/^- \*\*([A-Z]+)\*\*: (.+)$/gm)].map((match) => ({
    severity: match[1],
    text: stripMarkdown(match[2])
  }));
  return {
    date: content.match(/^Date: (.+)$/m)?.[1] ?? '',
    errors: count('Errors'),
    warnings: count('Warnings'),
    suggestions: count('Suggestions'),
    issues,
    present: true
  };
};

/** Parse the CLI's HELP template literal into sections of cmd/desc rows. */
const collectCli = (): CliSection[] => {
  let content = '';
  try {
    content = readText(CLI_PATH);
  } catch {
    return [];
  }
  const help = content.match(/const HELP = `([\s\S]*?)`;/)?.[1];
  if (!help) return [];
  const sections: CliSection[] = [];
  let current: CliSection | null = null;
  for (const line of help.split('\n')) {
    const heading = line.match(/^([A-Z][^:]+):$/);
    if (heading) {
      current = { section: heading[1], entries: [] };
      sections.push(current);
      continue;
    }
    if (!current) continue;
    const entry = line.match(/^  (\S.*?)\s{2,}(.+)$/);
    if (entry) {
      current.entries.push({ cmd: entry[1], desc: entry[2] });
    } else if (/^  \S/.test(line)) {
      // Entry with no inline description (e.g. long Examples lines).
      current.entries.push({ cmd: line.trim(), desc: '' });
    } else if (/^\s{4,}\S/.test(line) && current.entries.length) {
      // Continuation of the previous entry's description.
      current.entries[current.entries.length - 1].desc += ` ${line.trim()}`;
    }
  }
  return sections.filter((section) => section.entries.length);
};

const runtimeHistory = (): StatusSnapshot['runtime']['history'] => {
  const { state, gitDir, lastCommit } = historyStatus(FOLDERS.HOME);
  return { state, gitDir, lastCommit };
};

const collectRuntime = (): StatusSnapshot['runtime'] => {
  const now = new Date();
  const upgrade = getUpgradeStatus();
  return {
    version: PLUGIN_VERSION,
    pluginName: PLUGIN_NAME,
    upgradeCommand: chosenHost(FOLDERS.HOME).skill('upgrade'),
    runsCodex: HOSTS.some((host) => host.name === 'codex' && host.usedBy(FOLDERS.HOME)),
    home: FOLDERS.HOME,
    pluginRoot: FOLDERS.ROOT,
    timezone: TIMEZONE,
    date: now.toLocaleDateString('en-GB', {
      timeZone: TIMEZONE,
      weekday: 'short',
      day: '2-digit',
      month: 'short'
    }),
    isoDate: todayDate(now),
    time: nowTime(now),
    generatedAt: nowISO(now),
    lastSync: readCadence().sync ?? '',
    baselineVersion: upgrade.baseline,
    upgradeTarget: upgrade.target,
    upgradeState: upgrade.state,
    releasesBehind: upgrade.releasesBehind,
    history: runtimeHistory()
  };
};

// ── radar: per-session related tasks + plans ──────────────────────────
//
// The Recent tab links each session card to the tasks it worked on and the
// plans it produced, derived at build time from the session's transcript. The
// pure extraction/formatting lives in radar-refs.ts (config-free, testable);
// collect.ts owns only the disk I/O (locate + read the transcript).

/**
 * A session's conversation text on whichever host ran it. Claude Code's includes its tool-call inputs, where a plan's
 * path or a task id often appears; the other hosts' is the turns' text.
 */
const sessionText = (sessionId: string): string => {
  const found = locateSession(sessionId);
  if (found === null) {
    return '';
  }
  try {
    return found.host === 'claude'
      ? conversationTextFromLines(readFileSync(found.file, 'utf-8').split('\n'))
      : EXTRACTORS[found.host](found.file)
          .map((turn) => turn.text)
          .join('\n');
  } catch {
    return '';
  }
};

/** The 🔗 tasks + 📋 plans rows (raw HTML) for one session card; '' when none. */
const sessionMetaRows = (
  sessionId: string,
  taskIndex: Map<string, RadarTaskRef>,
  planTitles: Map<string, string>,
  markdownUrl: string
): string => {
  const refs = extractSessionRefs(sessionText(sessionId), taskIndex);
  return composeMetaRows(refs, taskIndex, planTitles, markdownUrl, FOLDERS.HOME);
};

/** Read the newest radar report's body and render it to HTML for the Sessions
 *  page Radar tab. `reports` must be newest-first (collectReports output). */
const collectRadarLatest = async (reports: ReportRef[], work: Work): Promise<RadarLatest | null> => {
  const ref = reports.find((report) => report.category === 'radar' && report.href);
  if (!ref) return null;
  let body = '';
  try {
    body = readText(resolve(FOLDERS.HOME, ref.href));
  } catch {
    return null;
  }
  // Lift the digest's trailing "--- *N sessions · window · scope*" footer out of
  // the body; the dashboard renders it below its own divider, with the radar
  // count note.
  let footer: string | undefined;
  const raw = stripFrontmatter(body)
    .trim()
    .replace(/\n*---\s*\n+\*([^\n]*)\*\s*$/, (_match, stats: string) => {
      footer = stats.trim();
      return '';
    });
  if (!raw) return null;
  // A report can write a card's title / body / resume on consecutive lines separated
  // by single newlines, which markdown collapses into one run-on paragraph.
  // Force a blank line after each "**N. …**" title line and before each "↳"
  // resume line so they render as distinct blocks. Idempotent: the negative
  // lookahead skips lines already blank-separated.
  const normalized = raw.replace(/^(\*\*\d+\..*)\n(?!\n)/gm, '$1\n\n').replace(/([^\n])\n(↳ )/g, '$1\n\n$2');
  // Per-session related tasks + plans, derived from each session's transcript;
  // built off `raw`/`normalized` only, so the Today feed (parseRadarSessions on
  // `raw`) is untouched and only the Recent tab gains them.
  const taskIndex = new Map<string, RadarTaskRef>(
    work.tasks.map((task) => [task.id, { title: task.title, filePath: resolve(FOLDERS.HOME, task.path) }])
  );
  const planTitles = new Map<string, string>(
    reports.filter((report) => report.category === 'plans' && report.href).map((report) => [report.href, report.title])
  );
  // Read each transcript at most once; both feeds reuse the same meta rows.
  const metaCache = new Map<string, string>();
  const metaFor = (sessionId: string): string => {
    const cached = metaCache.get(sessionId);
    if (cached !== undefined) return cached;
    const rows = sessionMetaRows(sessionId, taskIndex, planTitles, MARKDOWN_URL);
    metaCache.set(sessionId, rows);
    return rows;
  };
  const { marked } = await import('marked');
  // Replace each rendered resume paragraph with a `.radar-meta` box that groups
  // the session's tasks + plans (when any) and the resume command into one
  // subsection, set apart from the summary. Done post-marked so the box is a
  // block sibling (a <div> can't live inside the <p> marked emits) and a single
  // pass — no double-wrapping.
  // `breaks` keeps each checklist line on its own line instead of one run-on paragraph.
  // The report is sanitized before the boxes go in: they hold our own escaped links, which the sanitizer's defaults
  // would strip.
  const rendered = (await sanitizeHtml(await marked.parse(normalized, { breaks: true }))).replace(
    new RegExp(`<p>↳\\s*<code>(${RESUME_COMMAND.source})<\\/code><\\/p>`, 'g'),
    (_full, command: string, sessionId: string) => composeMetaBox(metaFor(sessionId), command)
  );
  // Wrap each session run (its `<strong>N. …</strong>` title paragraph through
  // its summary and meta box) in a `data-row` div so the Recent tab's filterbox
  // can show/hide whole sessions by matching title + summary text.
  const html = wrapRadarSessions(rendered);
  // Enrich the Today-feed rows with the same per-session meta (tasks + plans).
  const sessions = parseRadarSessions(raw).map((session) => {
    const sessionId = RESUME_COMMAND.exec(session.resume)?.[1];
    return { ...session, meta: sessionId ? metaFor(sessionId) : '' };
  });
  return {
    date: ref.date,
    time: ref.time,
    title: ref.title,
    href: ref.href,
    html,
    footer,
    sessions
  };
};

/** Wrap each rendered session run in `<div class="radar-session" data-row>` so
 *  the Recent tab's session filter can match against the row's full text (title
 *  + summary) and hide non-matches. A run spans from a numbered title paragraph
 *  up to the next one, the next `<h2>` section header, or the end. */
const wrapRadarSessions = (html: string): string =>
  html.replace(/(<p><strong>\d+\.[\s\S]*?)(?=<p><strong>\d+\.|<h2|$)/g, '<div class="radar-session" data-row>$1</div>');

/** Pull the report's per-session cards (`**N. Title** · *time ago*`, the session's checklist,
 *  then a `↳ claude --resume …` line) into structured rows for the Today feed. */
const parseRadarSessions = (raw: string): RadarSession[] => {
  const sessions: RadarSession[] = [];
  for (const block of raw.matchAll(
    /\*\*\d+\.\s*([\s\S]*?)\*\*\s*·\s*\*([^*]+)\*([\s\S]*?)(?=\n\*\*\d+\.\s|\n##\s|$)/g
  )) {
    const body = block[3];
    const resume = body.match(RESUME_LINE)?.[1]?.trim() ?? '';
    sessions.push({
      title: stripMarkdown(block[1].trim()),
      timeAgo: block[2].trim(),
      summary: stripMarkdown(radarSummary(body)),
      resume,
      meta: ''
    });
  }
  return sessions;
};

const MAX_THREADS = 12;

const collectMemoryThreads = (): string[] =>
  bulletsUnder(FILES.MEMORY, 'Active Threads').slice(0, MAX_THREADS).map(stripMarkdown);

const collectMemoryDecisions = (): string[] =>
  bulletsUnder(FILES.MEMORY, 'Recent Decisions').slice(0, MAX_THREADS).map(stripMarkdown);

const collectMemoryLearnings = (): string[] =>
  bulletsUnder(FILES.MEMORY, 'Learnings').slice(0, MAX_THREADS).map(stripMarkdown);

const collectMemoryPending = (): string[] =>
  bulletsUnder(FILES.MEMORY, 'Pending').slice(0, MAX_THREADS).map(stripMarkdown);

const collectMemoryDailyFiles = (): Array<{ name: string; href: string; summary: string }> => {
  // The `## Daily Memory` manifest carries a one-line summary per day file.
  const summaries = new Map<string, string>();
  for (const bullet of bulletsUnder(FILES.MEMORY, 'Daily Memory')) {
    const match = bullet.match(/^\[\[memory\/([^\]|]+)\]\]\s*—\s*(.+)$/);
    if (match) summaries.set(match[1], stripMarkdown(match[2]));
  }
  return listMarkdown(FOLDERS.MEMORY, (name) => !/^\d{4}-\d{2}-\d{2}/.test(name))
    .sort((a, b) => b.localeCompare(a))
    .map((name) => {
      const day = name.replace(MARKDOWN_RE, '');
      return { name: day, href: `knowledge/memory/${name}`, summary: summaries.get(day) ?? '' };
    });
};

const computeHealth = (snap: Omit<StatusSnapshot, 'health'>): Health => {
  const overdue = snap.tasks.overdue;
  const pendingCompiles = snap.compile.pending;
  const logErrors = snap.logs.errors;
  const missingImports = snap.context.staticImports.filter((item) => !item.present).length;
  const malformedTasks = snap.tasks.malformed.length;
  return {
    overdue,
    pendingCompiles,
    logErrors,
    missingImports,
    malformedTasks,
    ok: overdue === 0 && pendingCompiles === 0 && logErrors === 0 && missingImports === 0 && malformedTasks === 0
  };
};

/** appTab links go through the opener app, which needs an absolute path;
 *  in-frame ones are HOME-relative. */
const surfaceAt = (absPath: string, entry: Omit<SurfaceLink, 'href'>): SurfaceLink => ({
  ...entry,
  href: entry.appTab ? absPath : relative(FOLDERS.HOME, absPath)
});

/** Surfaces are discovered by convention, never configured: the HOME-root
 *  roadmap.html (the north star, opened as a new tab) leads, then every
 *  project's dashboard.html. A project's own roadmap or attention page is
 *  deliberately absent — it belongs on that project's card, not in a sidebar
 *  that grows a row per project. */
const collectSurfaces = (): SurfaceLink[] =>
  surfaceFiles().map(({ kind, title, path }) =>
    surfaceAt(path, kind === 'roadmap' ? { title, icon: '🗺️', appTab: true } : { title, icon: '📊', appTab: false })
  );

const collectPinned = (work: Work): SurfaceLink[] =>
  work.pins.map((pin) =>
    surfaceAt(resolve(FOLDERS.HOME, pin.path), { title: pin.title, icon: pin.icon, appTab: true })
  );

const toReportRef = (report: WorkReport): ReportRef => {
  const { date, time, title, path, skill, status, category } = report;
  return { date, time, title, href: path, skill, status, category, updated: lastUpdate(report) };
};

const MAX_REPORTS = 60;

// Built now, so the page is current with no heartbeat running; it keeps the last tick's time, which says how fresh it is.
const collectHeartbeat = async (): Promise<StatusSnapshot['heartbeat']> => ({
  view: await viewNow(new Date()),
  script: relative(FOLDERS.HOME, FILES.HEARTBEAT_VIEW_JS).split(sep).join('/'),
  words: heartbeatWords()
});

/**
 * Everything the dashboard shows. The tasks and projects come from `work`, so a rebuild that already built the
 * model passes it in rather than reading the files again.
 */
export const collectStatus = async (work: Work = buildWork()): Promise<StatusSnapshot> => {
  const allReports = work.reports.map(toReportRef);
  const runtime = collectRuntime();
  const knowledge = collectKnowledge(runtime.isoDate);
  const base = {
    runtime,
    persona: collectPersona(),
    // A run's report is stored relative to the reports folder; the page links it by its absolute path.
    responsibilities: withoutReplaced(gatherCards(cachedRootsSync())).map((card) => ({
      ...card,
      history: card.history.map((run) => (run.report ? { ...run, report: resolve(FOLDERS.REPORTS, run.report) } : run))
    })),
    heartbeat: await collectHeartbeat(),
    live: readLive(),
    operator: collectOperatorInfo(knowledge.facets),
    markdownUrl: MARKDOWN_URL,
    projectHues: projectHues(),
    surfaces: collectSurfaces(),
    pinned: collectPinned(work),
    skills: collectSkills(),
    mcp: await collectMcp(),
    goals: goalsView(work),
    tasksSummary: work.tasksSummary,
    memoryThreads: collectMemoryThreads(),
    memoryDecisions: collectMemoryDecisions(),
    memoryLearnings: collectMemoryLearnings(),
    memoryPending: collectMemoryPending(),
    memoryDailyFiles: collectMemoryDailyFiles(),
    sessions: collectSessions(runtime.isoDate),
    news: collectNews(),
    lint: collectLint(),
    cli: collectCli(),
    hooks: collectHooks(),
    mods: collectMods(),
    knowledge,
    compile: await collectCompile(),
    tasks: collectTasks(work, runtime.isoDate),
    context: await collectContext(),
    settings: collectSettings(),
    logs: collectLogs(),
    reports: byLastUpdate(work.reports).slice(0, MAX_REPORTS).map(toReportRef),
    reportsTotal: allReports.length,
    radarLatest: await collectRadarLatest(allReports, work),
    attention: collectAttentionView('', work),
    inbox: collectInbox(work.tasks),
    changelog: parseChangelog()
  };
  return { ...base, health: computeHealth(base) };
};
