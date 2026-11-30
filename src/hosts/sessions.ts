import type { HostName } from '@/hosts/contract';
import { resumeCommand } from '@/hosts/resume';
import { EXTRACTORS } from '@/hosts/transcripts';
import type { TranscriptTurn } from '@/knowledge/types';
import { isRecord } from '@/shared/json-block';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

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
  turns: TranscriptTurn[];
  resume: string;
}

/**
 * Where each host keeps its sessions.
 */
export interface SessionStores {
  claude: string;
  codex: string;
  antigravity: string;
}

export const defaultStores = (home = homedir()): SessionStores => ({
  claude: join(home, '.claude', 'projects'),
  codex: join(home, '.codex'),
  antigravity: join(home, '.gemini', 'antigravity-cli')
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
  stores?: SessionStores;
}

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
 * Whether `cwd` is a scope folder, beneath it, or a sibling that extends its name (`acme` claims `acme/web` and the
 * worktree `acme-billing`, never `acmeweb`). Claude Code's encoded transcript folders match the same way.
 */
export const inScope = (cwd: string | null, scopes: readonly string[] | null): boolean =>
  scopes === null ||
  (cwd !== null &&
    scopes.some((scope) => cwd === scope || (cwd.startsWith(scope) && /[^A-Za-z0-9]/.test(cwd.charAt(scope.length)))));

// ── Claude Code ──────────────────────────────────────────────────────

interface ClaudeRecord {
  type?: string;
  aiTitle?: string;
  customTitle?: string;
  isSidechain?: boolean;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
  message?: { content?: unknown };
}

const claudeBlockText = (block: unknown): string | null =>
  isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : null;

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

const claudeTexts = (record: ClaudeRecord): (string | null)[] => {
  const content = record.message?.content;
  return typeof content === 'string' ? [content] : Array.isArray(content) ? content.map(claudeBlockText) : [];
};

const claudeOperatorTexts = (record: ClaudeRecord): string[] =>
  claudeTexts(record)
    .map((value) => (value === null ? null : (commandInvocation(value) ?? (isOperatorText(value) ? value : null))))
    .filter((value): value is string => value !== null);

const claudeTurns = (record: ClaudeRecord): TranscriptTurn[] => {
  if (record.type === 'user') {
    // One prompt can carry several text blocks (an image note and the words); it is still one turn, as capture keeps it.
    const texts = claudeOperatorTexts(record);
    return texts.length > 0 ? [{ role: 'user', text: texts.join('\n') }] : [];
  }
  if (record.type === 'assistant') {
    return claudeTexts(record)
      .filter((value): value is string => value !== null && value.trim().length > 0)
      .map((value): TranscriptTurn => ({ role: 'assistant', text: value }));
  }
  return [];
};

const lastOf = (records: readonly ClaudeRecord[], pick: (record: ClaudeRecord) => string | undefined): string | null =>
  records
    .map(pick)
    .filter((value): value is string => Boolean(value))
    .at(-1) ?? null;

const readClaude = (path: string): HostSession => {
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
    turns: body.flatMap(claudeTurns),
    resume: resumeCommand('claude', id)
  };
};

/**
 * Transcript folders encode the launch cwd with every non-alphanumeric flattened to `-`.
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

const claudeSessions = (store: string, { since, scopes }: ReadOptions): HostSession[] =>
  claudeFiles(store)
    .filter((path) => claudeFolderInScope(basename(dirname(path)), scopes))
    .filter((path) => mtimeOf(path) >= since)
    .map(readClaude);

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

const readCodex = (path: string, titles: Map<string, string>): HostSession | null => {
  const records = readLines(path).filter(isRecord);
  const meta = records.find((record) => record.type === 'session_meta')?.payload;
  // A subagent's thread names its parent in `thread_source`; only the operator's own threads are sessions.
  if (!isRecord(meta) || meta.thread_source !== 'user') {
    return null;
  }
  const id = text(meta.id) ?? text(meta.session_id);
  if (id === undefined) {
    return null;
  }
  const timestamps = records.map((record) => text(record.timestamp)).filter((value): value is string => Boolean(value));
  const lastTimestamp = timestamps.at(-1) ?? null;
  const git = isRecord(meta.git) ? meta.git : {};
  return {
    host: 'codex',
    id,
    file: path,
    title: titles.get(id) ?? null,
    cwd: text(meta.cwd) ?? null,
    branch: text(git.branch) ?? null,
    started: text(meta.timestamp) ?? timestamps[0] ?? null,
    lastTimestamp,
    lastActive: epoch(lastTimestamp, mtimeOf(path)),
    turns: EXTRACTORS.codex(path),
    resume: resumeCommand('codex', id)
  };
};

const codexSessions = (store: string, { since, scopes }: ReadOptions): HostSession[] => {
  const recent = codexFiles(store).filter((path) => mtimeOf(path) >= since);
  if (recent.length === 0) {
    return [];
  }
  const titles = codexTitles(store);
  return recent
    .map((path) => readCodex(path, titles))
    .filter((session): session is HostSession => session !== null && inScope(session.cwd, scopes));
};

// ── Antigravity ──────────────────────────────────────────────────────

const antigravityTranscript = (store: string, id: string): string =>
  join(store, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');

/**
 * Antigravity's transcripts don't name their folder; its prompt history does, per conversation.
 */
const antigravityWorkspaces = (store: string): Map<string, string> =>
  new Map(
    readLines(join(store, 'history.jsonl')).flatMap((entry) =>
      isRecord(entry) && text(entry.conversationId) && text(entry.workspace)
        ? [[String(entry.conversationId), String(entry.workspace)] as const]
        : []
    )
  );

const readAntigravity = (path: string, id: string, workspaces: Map<string, string>): HostSession => {
  const timestamps = readLines(path)
    .map((step) => (isRecord(step) ? text(step.created_at) : undefined))
    .filter((value): value is string => Boolean(value));
  const lastTimestamp = timestamps.at(-1) ?? null;
  return {
    host: 'antigravity',
    id,
    file: path,
    title: null,
    cwd: workspaces.get(id) ?? null,
    branch: null,
    started: timestamps[0] ?? null,
    lastTimestamp,
    lastActive: epoch(lastTimestamp, mtimeOf(path)),
    turns: EXTRACTORS.antigravity(path),
    resume: resumeCommand('antigravity', id)
  };
};

const antigravitySessions = (store: string, { since, scopes }: ReadOptions): HostSession[] => {
  const recent = entries(join(store, 'brain'))
    .map((id) => ({ id, path: antigravityTranscript(store, id) }))
    .filter(({ path }) => mtimeOf(path) >= since);
  if (recent.length === 0) {
    return [];
  }
  const workspaces = antigravityWorkspaces(store);
  return recent
    .map(({ id, path }) => readAntigravity(path, id, workspaces))
    .filter((session) => inScope(session.cwd, scopes));
};

// ── Every host ───────────────────────────────────────────────────────

/**
 * Every host's sessions active since `since` that ran in scope, newest first. A host with no store on this machine
 * contributes nothing.
 */
export const readSessions = (options: ReadOptions): HostSession[] => {
  const stores = options.stores ?? defaultStores();
  return [
    ...claudeSessions(stores.claude, options),
    ...codexSessions(stores.codex, options),
    ...antigravitySessions(stores.antigravity, options)
  ]
    .filter((session) => session.lastActive >= options.since)
    .sort((first, second) => second.lastActive - first.lastActive);
};

/**
 * Where the session with this id is stored, on whichever host ran it, without reading it; null when no host has it.
 */
export const locateSession = (
  id: string,
  stores: SessionStores = defaultStores()
): { host: HostName; file: string } | null => {
  // The id becomes part of a path, so only an id's own characters are accepted.
  if (!/^[A-Za-z0-9-]+$/.test(id)) {
    return null;
  }
  const claude = entries(stores.claude)
    .map((folder) => join(stores.claude, folder, `${id}.jsonl`))
    .find((path) => existsSync(path));
  if (claude !== undefined) {
    return { host: 'claude', file: claude };
  }
  const codex = codexFiles(stores.codex).find((path) => path.endsWith(`-${id}.jsonl`));
  if (codex !== undefined) {
    return { host: 'codex', file: codex };
  }
  const antigravity = antigravityTranscript(stores.antigravity, id);
  return existsSync(antigravity) ? { host: 'antigravity', file: antigravity } : null;
};

/**
 * The session with this id on whichever host ran it, or null.
 */
export const findSession = (id: string, stores: SessionStores = defaultStores()): HostSession | null => {
  const found = locateSession(id, stores);
  if (found === null) {
    return null;
  }
  switch (found.host) {
    case 'claude':
      return readClaude(found.file);
    case 'codex':
      return readCodex(found.file, codexTitles(stores.codex));
    case 'antigravity':
      return readAntigravity(found.file, id, antigravityWorkspaces(stores.antigravity));
  }
};
