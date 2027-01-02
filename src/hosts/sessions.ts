import { FOLDERS } from '@/config';
import { codexAccountOf } from '@/home/codex-account';
import { codexDataDir, isSubagentThread } from '@/hosts/adapters/codex/host';
import { HOST_NAMES, type HostName } from '@/hosts/contract';
import { resumeCommand } from '@/hosts/resume';
import { EXTRACTORS } from '@/hosts/transcripts';
import type { TranscriptTurn } from '@/knowledge/types';
import { isRecord } from '@/shared/json-block';
import { log as baseLog } from '@/shared/log';
import { isInside } from '@/shared/paths';
import { Database } from 'bun:sqlite';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * One session on any host, in the shape every reader of sessions shares: who ran it where, its turns in order, and the
 * command that resumes it.
 */
export interface HostSession {
  host: HostName;
  id: string;
  file: string;
  title: string | null;
  cwd: string | null;
  branch: string | null;
  /**
   * ISO timestamp of the session's first record, as the transcript wrote it.
   */
  started: string | null;
  lastTimestamp: string | null;
  /**
   * Epoch ms of the last activity: the transcript's own last timestamp, its file's mtime only when it has none, since a
   * host keeps an open session's file mtime moving while it idles.
   */
  lastActive: number;
  /**
   * Its turns as capture reads them, so a turn capture never keeps (the heartbeat's runs, an ask's exchange) is marked
   * `background`.
   */
  turns: TranscriptTurn[];
  resume: string;
}

/**
 * Where each host keeps its sessions.
 */
export interface SessionStores {
  claude: string;
  codex: string;
  /**
   * The home's own Codex account, whose sessions sit apart from the operator's.
   */
  codexAccount?: string;
  antigravity: string;
}

const defaultStores = (): SessionStores => ({
  claude: join(homedir(), '.claude', 'projects'),
  codex: codexDataDir(),
  codexAccount: codexAccountOf(FOLDERS.HOME),
  antigravity: join(homedir(), '.gemini', 'antigravity-cli')
});

export interface ReadOptions {
  /**
   * Epoch ms; a session last active before it is left out.
   */
  since: number;
  /**
   * Folders a session must have run in or beneath; null reads every session.
   */
  scopes: readonly string[] | null;
  /**
   * The hosts to read; every host when left out.
   */
  hosts?: readonly HostName[];
  stores?: SessionStores;
}

const log = baseLog.session.with('sessions');

/**
 * A session file in the window that couldn't be read as a session. Many of them on one host, for one reason, mean the
 * host changed its format.
 */
export interface UnreadSession {
  host: HostName;
  file: string;
  reason: string;
}

/**
 * A read: the session, the reason it couldn't be read, or null for a file that is no session to report (a subagent's
 * thread, a headless run, or one outside the scope).
 */
type Read = HostSession | UnreadSession | null;

const isUnread = (read: Read): read is UnreadSession => read !== null && 'reason' in read;

const isSession = (read: Read): read is HostSession => read !== null && !('reason' in read);

/**
 * A transcript's turns, or null when it can't be read (deleted or moved since it was listed).
 */
const turnsOf = (host: HostName, path: string): TranscriptTurn[] | null => {
  try {
    return EXTRACTORS[host](path);
  } catch {
    return null;
  }
};

const parseLines = (raw: string): unknown[] =>
  raw.split('\n').flatMap((line) => {
    if (!line.trim()) {
      return [];
    }
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });

const readLines = (path: string): unknown[] => {
  try {
    return parseLines(readFileSync(path, 'utf-8'));
  } catch {
    return [];
  }
};

const entries = (path: string): string[] => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};

const mtimeOf = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

const epoch = (iso: string | null, fallback: number): number => {
  const parsed = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(parsed) ? fallback : parsed;
};

/**
 * Whether `cwd` is a scope folder, beneath it, or a worktree beside it named `<folder>-<slug>` (`acme` claims `acme/web`
 * and `acme-billing`, never `acmeweb` or `acme.other`).
 */
export const inScope = (cwd: string | null, scopes: readonly string[] | null): boolean =>
  scopes === null ||
  (cwd !== null &&
    scopes.some((scope) => cwd === scope || cwd.startsWith(`${scope}${sep}`) || cwd.startsWith(`${scope}-`)));

// ── Claude Code ──────────────────────────────────────────────────────

interface ClaudeRecord {
  type?: string;
  aiTitle?: string;
  customTitle?: string;
  isSidechain?: boolean;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
}

const isOperatorText = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('<') || trimmed.startsWith('[Request interrupted')) {
    return false;
  }
  return !trimmed.startsWith('Base directory for this skill:');
};

/**
 * A slash-command turn is the operator's own words: `/name args` from its invocation tags.
 */
const commandInvocation = (value: string): string | null => {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(value)?.[1]?.trim();
  if (!name) {
    return null;
  }
  const args = /<command-args>([^<]*)<\/command-args>/.exec(value)?.[1]?.trim();
  return [name, args].filter(Boolean).join(' ');
};

/**
 * A prompt as the operator would recognise it: a slash command as `/name args`, their own words as written. A skill's
 * injected text or the host's own notes is no prompt.
 */
const asTyped = (turn: TranscriptTurn): TranscriptTurn[] => {
  if (turn.role === 'assistant') {
    return [turn];
  }
  const typed = commandInvocation(turn.text) ?? (isOperatorText(turn.text) ? turn.text : null);
  return typed === null ? [] : [{ ...turn, text: typed }];
};

const lastOf = (records: readonly ClaudeRecord[], pick: (record: ClaudeRecord) => string | undefined): string | null =>
  records
    .map(pick)
    .filter((value): value is string => Boolean(value))
    .at(-1) ?? null;

/** `said` picks the turns a reader of the session sees. */
const readClaude = (path: string, said: (turn: TranscriptTurn) => TranscriptTurn[] = asTyped): Read => {
  const turns = turnsOf('claude', path);
  if (turns === null) {
    return { host: 'claude', file: path, reason: 'unreadable' };
  }
  const records = readLines(path).filter(isRecord) as ClaudeRecord[];
  // `/rename` writes a custom-title record, which Claude Code prefers over the first-prompt ai-title.
  const title =
    records.filter((record) => record.type === 'custom-title' && record.customTitle).at(-1)?.customTitle ??
    records.filter((record) => record.type === 'ai-title' && record.aiTitle).at(-1)?.aiTitle ??
    null;
  const body = records.filter(
    (record) => record.type !== 'ai-title' && record.type !== 'custom-title' && !record.isSidechain
  );
  const timestamps = body.map((record) => record.timestamp).filter((value): value is string => Boolean(value));
  const lastTimestamp = timestamps.at(-1) ?? null;
  const id = basename(path).replace(/\.jsonl$/, '');
  return {
    host: 'claude',
    id,
    file: path,
    title,
    cwd: lastOf(body, (record) => record.cwd),
    branch: lastOf(body, (record) => record.gitBranch),
    started: timestamps[0] ?? null,
    lastTimestamp,
    lastActive: epoch(lastTimestamp, mtimeOf(path)),
    turns: turns.flatMap(said),
    resume: resumeCommand('claude', id)
  };
};

/**
 * Transcript folders encode the launch cwd with every non-alphanumeric flattened to `-`, so a folder beside the scope
 * can't be told from a worktree: both match.
 */
const encodeCwd = (path: string): string => path.replace(/[^A-Za-z0-9-]/g, '-');

const claudeFolderInScope = (folder: string, scopes: readonly string[] | null): boolean =>
  scopes === null || scopes.map(encodeCwd).some((encoded) => folder === encoded || folder.startsWith(`${encoded}-`));

const claudeFiles = (store: string): string[] =>
  entries(store).flatMap((folder) =>
    entries(join(store, folder))
      .filter((name) => name.endsWith('.jsonl') && !name.startsWith('agent-'))
      .map((name) => join(store, folder, name))
  );

const claudeSessions = (store: string, { since, scopes }: ReadOptions): Read[] =>
  claudeFiles(store)
    .filter((path) => claudeFolderInScope(basename(dirname(path)), scopes))
    .filter((path) => mtimeOf(path) >= since)
    .map((path) => readClaude(path));

// What closing a session leaves behind, which says nothing. Anything else after its last word is news, even words the
// host could have written: a tagged answer is still the operator's.
const withoutExit = (turn: TranscriptTurn): TranscriptTurn[] => (turn.role === 'user' && /^\s*<local-command-/.test(turn.text) ? [] : [turn]);

/**
 * The Claude Code sessions that are `home`'s own, all since a time or one by its id, with every turn after its last word:
 * started in the home itself and still inside it. A folder beside it can be another agent's, and a session started
 * anywhere else opens again only from there.
 */
export const claudeSessionsOf = (
  home: string,
  { since = 0, id }: { since?: number; id?: string },
  store: string = defaultStores().claude
): HostSession[] => {
  const folder = join(store, encodeCwd(home));
  return entries(folder)
    .filter((name) => (id === undefined ? name.endsWith('.jsonl') && !name.startsWith('agent-') : name === `${id}.jsonl`))
    .map((name) => join(folder, name))
    .filter((path) => mtimeOf(path) >= since && claudeFolderCwd([path]) === home)
    .map((path) => readClaude(path, withoutExit))
    .filter(isSession)
    .filter(({ cwd, lastActive }) => cwd !== null && isInside(cwd, home) && lastActive >= since);
};

// ── Codex ────────────────────────────────────────────────────────────

const codexFiles = (store: string): string[] => {
  const root = join(store, 'sessions');
  return entries(root).flatMap((year) =>
    entries(join(root, year)).flatMap((month) =>
      entries(join(root, year, month)).flatMap((day) =>
        entries(join(root, year, month, day))
          .filter((name) => name.startsWith('rollout-') && name.endsWith('.jsonl'))
          .map((name) => join(root, year, month, day, name))
      )
    )
  );
};

/**
 * The session id a rollout's file name ends with, after its start time: `rollout-<YYYY-MM-DDTHH-MM-SS>-<id>.jsonl`.
 */
const codexIdOf = (path: string): string | undefined =>
  /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/.exec(basename(path))?.[1];

/** Each Codex folder with sessions to read, and whether it is the agent's own account. */
const codexStores = ({ codex, codexAccount }: SessionStores): { store: string; own: boolean }[] => [
  { store: codex, own: false },
  ...(codexAccount === undefined ? [] : [{ store: codexAccount, own: true }])
];

interface CodexStore {
  titles: Map<string, string>;
  own: boolean;
}

/**
 * Codex's thread names by session id, the last one written winning, as `codex resume`'s picker shows them.
 */
const codexTitles = (store: string): Map<string, string> =>
  new Map(
    readLines(join(store, 'session_index.jsonl')).flatMap((entry) =>
      isRecord(entry) && text(entry.id) && text(entry.thread_name)
        ? [[String(entry.id), String(entry.thread_name)] as const]
        : []
    )
  );

const readCodex = (path: string, { titles, own }: CodexStore, scopes: readonly string[] | null): Read => {
  const unread = (reason: string): UnreadSession => ({ host: 'codex', file: path, reason });
  const records = readLines(path).filter(isRecord);
  const meta = records.find((record) => record.type === 'session_meta')?.payload;
  if (!isRecord(meta)) {
    return unread(records.length === 0 ? 'unreadable' : 'no session_meta record');
  }
  if (isSubagentThread(meta)) {
    return null;
  }
  // The operator's own threads say `user`, or carry no `thread_source` at all from Codex versions before the field.
  if (meta.thread_source !== undefined && meta.thread_source !== 'user') {
    return unread(`thread_source is ${JSON.stringify(meta.thread_source)}, not "user"`);
  }
  const cwd = text(meta.cwd) ?? null;
  if (!inScope(cwd, scopes)) {
    return null;
  }
  const id = text(meta.id);
  const turns = turnsOf('codex', path);
  if (id === undefined || turns === null) {
    return unread(id === undefined ? 'no session id' : 'unreadable');
  }
  const timestamps = records.map((record) => text(record.timestamp)).filter((value): value is string => Boolean(value));
  const lastTimestamp = timestamps.at(-1) ?? null;
  const git = isRecord(meta.git) ? meta.git : {};
  return {
    host: 'codex',
    id,
    file: path,
    title: titles.get(id) ?? null,
    cwd,
    branch: text(git.branch) ?? null,
    started: timestamps[0] ?? null,
    lastTimestamp,
    lastActive: epoch(lastTimestamp, mtimeOf(path)),
    turns,
    resume: resumeCommand('codex', id, own)
  };
};

const codexSessions = (stores: SessionStores, { since, scopes }: ReadOptions): Read[] =>
  codexStores(stores).flatMap(({ store, own }) => {
    const titles = codexTitles(store);
    return codexFiles(store)
      .filter((path) => mtimeOf(path) >= since)
      .map((path) => readCodex(path, { titles, own }, scopes));
  });

// ── Antigravity ──────────────────────────────────────────────────────

const antigravityTranscript = (store: string, id: string): string =>
  join(store, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');

/**
 * Antigravity's transcripts don't name their folder; its prompt history does, per conversation. The history holds only
 * prompts typed into its terminal, so a headless run or a subagent's conversation has no entry.
 */
const antigravityWorkspaces = (store: string): Map<string, string> =>
  new Map(
    readLines(join(store, 'history.jsonl')).flatMap((entry) =>
      isRecord(entry) && text(entry.conversationId) && text(entry.workspace)
        ? [[String(entry.conversationId), String(entry.workspace)] as const]
        : []
    )
  );

/**
 * Antigravity's conversation titles by id, from the summary store it keeps beside its transcripts; a conversation it
 * hasn't titled yet has none. Opened immutable, so a running session never meets a lock, and a store that can't be read
 * costs only the titles.
 */
const antigravityTitles = (store: string): Map<string, string> => {
  const path = join(store, 'conversation_summaries.db');
  if (!existsSync(path)) {
    return new Map();
  }
  try {
    const db = new Database(`${pathToFileURL(path).href}?immutable=1`, { readonly: true });
    try {
      return new Map(
        db
          .query("select conversation_id, title from conversation_summaries where title != ''")
          .all()
          .flatMap((row) => {
            const [id, title] = isRecord(row) ? [text(row.conversation_id), text(row.title)] : [];
            return id && title ? [[id, title] as const] : [];
          })
      );
    } finally {
      db.close();
    }
  } catch (err) {
    log.warn(`antigravity: titles not read from ${path}: ${err instanceof Error ? err.message : String(err)}`);
    return new Map();
  }
};

const readAntigravity = (
  path: string,
  id: string,
  workspaces: Map<string, string>,
  titles: Map<string, string>,
  scopes: readonly string[] | null
): Read => {
  const cwd = workspaces.get(id);
  if (cwd === undefined || !inScope(cwd, scopes)) {
    return null;
  }
  const turns = turnsOf('antigravity', path);
  if (turns === null) {
    return { host: 'antigravity', file: path, reason: 'unreadable' };
  }
  const timestamps = readLines(path)
    .map((step) => (isRecord(step) ? text(step.created_at) : undefined))
    .filter((value): value is string => Boolean(value));
  const lastTimestamp = timestamps.at(-1) ?? null;
  return {
    host: 'antigravity',
    id,
    file: path,
    title: titles.get(id) ?? null,
    cwd,
    branch: null,
    started: timestamps[0] ?? null,
    lastTimestamp,
    lastActive: epoch(lastTimestamp, mtimeOf(path)),
    turns,
    resume: resumeCommand('antigravity', id)
  };
};

const antigravitySessions = (store: string, { since, scopes }: ReadOptions): Read[] => {
  const workspaces = antigravityWorkspaces(store);
  const titles = antigravityTitles(store);
  return (
    entries(join(store, 'brain'))
      .map((id) => ({ id, path: antigravityTranscript(store, id) }))
      // A conversation folder can hold no transcript yet.
      .filter(({ path }) => existsSync(path) && mtimeOf(path) >= since)
      .map(({ id, path }) => readAntigravity(path, id, workspaces, titles, scopes))
  );
};

// ── Listing without reading ──────────────────────────────────────────

/**
 * A session's file as a listing sees it, read no further than its opening records: where it ran, its size and its dates.
 */
export interface SessionFile {
  host: HostName;
  file: string;
  cwd: string;
  bytes: number;
  /**
   * Epoch ms of the file's creation and its last change.
   */
  created: number;
  modified: number;
}

const HEAD_BYTES = 64 * 1024;

/**
 * The records in a file's first 64 KB, without the line the cut ends in.
 */
const headLines = (path: string): unknown[] => {
  try {
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(HEAD_BYTES);
      const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
      const raw = buffer.subarray(0, read).toString('utf-8');
      return parseLines(read === HEAD_BYTES ? raw.slice(0, raw.lastIndexOf('\n') + 1) : raw);
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
};

const fileOf = (host: HostName, file: string, cwd: string): SessionFile[] => {
  try {
    const stats = statSync(file);
    return [{ host, file, cwd, bytes: stats.size, created: stats.birthtimeMs, modified: stats.mtimeMs }];
  } catch {
    return [];
  }
};

/**
 * Every session in a Claude Code folder ran from the folder's launch cwd, so the newest transcript that names one names
 * it for all of them.
 */
const claudeFolderCwd = (files: readonly string[]): string | null =>
  [...files]
    .sort((first, second) => mtimeOf(second) - mtimeOf(first))
    .slice(0, 3)
    .map(
      (file) =>
        (headLines(file).filter(isRecord) as ClaudeRecord[]).find((record) => !record.isSidechain && record.cwd)?.cwd
    )
    .find((cwd): cwd is string => Boolean(cwd)) ?? null;

const claudeListing = (store: string): SessionFile[] =>
  entries(store).flatMap((folder) => {
    const files = entries(join(store, folder))
      .filter((name) => name.endsWith('.jsonl') && !name.startsWith('agent-'))
      .map((name) => join(store, folder, name));
    const cwd = files.length ? claudeFolderCwd(files) : null;
    return cwd === null ? [] : files.flatMap((file) => fileOf('claude', file, cwd));
  });

const codexListing = (store: string): SessionFile[] =>
  codexFiles(store).flatMap((file) => {
    const meta = headLines(file)
      .filter(isRecord)
      .find((record) => record.type === 'session_meta')?.payload;
    const operatorThread =
      isRecord(meta) && !isSubagentThread(meta) && (meta.thread_source === undefined || meta.thread_source === 'user');
    const cwd = operatorThread ? text(meta.cwd) : undefined;
    return cwd === undefined ? [] : fileOf('codex', file, cwd);
  });

const antigravityListing = (store: string): SessionFile[] => {
  const workspaces = antigravityWorkspaces(store);
  return entries(join(store, 'brain')).flatMap((id) => {
    const cwd = workspaces.get(id);
    const file = antigravityTranscript(store, id);
    return cwd !== undefined && existsSync(file) ? fileOf('antigravity', file, cwd) : [];
  });
};

/**
 * Every host's operator sessions on this machine, from their names, sizes and opening records only, so a store of many
 * gigabytes lists in well under a second. Subagent threads, headless runs and sessions with no folder are left out.
 */
export const listSessionFiles = (stores: SessionStores = defaultStores()): SessionFile[] => [
  ...claudeListing(stores.claude),
  ...codexStores(stores).flatMap(({ store }) => codexListing(store)),
  ...antigravityListing(stores.antigravity)
];

// ── Every host ───────────────────────────────────────────────────────

/**
 * Every host's sessions active since `since` that ran in scope, newest first, and the files in the window that
 * couldn't be read as one. A host with no store on this machine contributes nothing.
 */
export const scanSessions = (options: ReadOptions): { sessions: HostSession[]; unread: UnreadSession[] } => {
  const stores = options.stores ?? defaultStores();
  const readers: Record<HostName, () => Read[]> = {
    claude: () => claudeSessions(stores.claude, options),
    codex: () => codexSessions(stores, options),
    antigravity: () => antigravitySessions(stores.antigravity, options)
  };
  const reads = (options.hosts ?? HOST_NAMES).flatMap((host) => readers[host]());
  return {
    sessions: reads
      .filter(isSession)
      .filter((session) => session.lastActive >= options.since)
      .sort((first, second) => second.lastActive - first.lastActive),
    unread: reads.filter(isUnread)
  };
};

/**
 * `scanSessions`' sessions, with one warning per host and reason for the files it couldn't read, so a host's format
 * change shows in the log and on stderr instead of as sessions quietly missing.
 */
export const readSessions = (options: ReadOptions): HostSession[] => {
  const { sessions, unread } = scanSessions(options);
  const groups = Map.groupBy(unread, (entry) => `${entry.host}: ${entry.reason}`);
  groups.forEach((entries, key) =>
    log.warn(`${key}: ${entries.length} session file(s) not read, e.g. ${entries[0]?.file ?? ''}`)
  );
  return sessions;
};

/**
 * Where a session is stored, found by its id or the start of it (older notes recorded only 8 characters), on whichever
 * host ran it, in any folder and at any age, without reading it; null when no host has it.
 */
export const locateSession = (
  id: string,
  stores: SessionStores = defaultStores()
): { host: HostName; id: string; file: string; resume: string } | null => {
  // The id becomes part of a path, so only an id's own characters are accepted.
  if (!/^[A-Za-z0-9-]+$/.test(id)) {
    return null;
  }
  const claude = claudeFiles(stores.claude).find((path) => basename(path).startsWith(id));
  if (claude !== undefined) {
    const claudeId = basename(claude).replace(/\.jsonl$/, '');
    return { host: 'claude', id: claudeId, file: claude, resume: resumeCommand('claude', claudeId) };
  }
  const [codex] = codexStores(stores).flatMap(({ store, own }) =>
    codexFiles(store).flatMap((file) => {
      const codexId = codexIdOf(file);
      return codexId?.startsWith(id)
        ? [{ host: 'codex' as const, id: codexId, file, resume: resumeCommand('codex', codexId, own) }]
        : [];
    })
  );
  if (codex !== undefined) {
    return codex;
  }
  const antigravity = entries(join(stores.antigravity, 'brain')).find(
    (folder) => folder.startsWith(id) && existsSync(antigravityTranscript(stores.antigravity, folder))
  );
  return antigravity === undefined
    ? null
    : {
        host: 'antigravity',
        id: antigravity,
        file: antigravityTranscript(stores.antigravity, antigravity),
        resume: resumeCommand('antigravity', antigravity)
      };
};
