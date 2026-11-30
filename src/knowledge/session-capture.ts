/**
 * Harness-agnostic session-capture core. Used by:
 *  - Claude Code's SessionEnd / PreCompact hooks via `src/cli.ts session-capture --hook-protocol=claude`.
 *  - Codex CLI's SessionEnd hook via `src/cli.ts session-capture --hook-protocol=codex`
 *    (`--format=codex` reads its rollout JSONL).
 *  - Future harnesses — each adds a transcript-format adapter + a
 *    `--hook-protocol=<host>` envelope in `src/cli.ts`.
 *
 * This module knows nothing about hook envelopes (stdin/stdout JSON shapes) —
 * that's the CLI wrapper's job. It takes plain args, applies self-defer +
 * exclusion + min-turns filtering + secret redaction, and appends to today's
 * session log.
 */
import { isThrowawaySkill } from '../../mods/shared/background';
import { FOLDERS, KNOWLEDGE, PLUGIN_NAME, isInitialized } from '@/config';
import type { HostName } from '@/hosts/contract';
import { backgroundByText, isCaveatOnly, unkeptRun } from '@/hosts/claude-transcript';
import { ENTRY_SEPARATOR, escapeTurnMarkers, formatEntryHeader } from '@/knowledge/session-format';
import {
  adoptLegacyKey,
  diffTurns,
  fingerprintTurn,
  loadIndex,
  recordCapture,
  saveIndex
} from '@/knowledge/session-index';
import { redactSecrets } from '@/knowledge/utils';
import { nowTime, todayDate } from '@/shared/date';
import { log as baseLog } from '@/shared/log';
import { writeJsonAtomic } from '@/shared/utils';
import type { CaptureEvent, SessionIndex, TranscriptTurn } from '@/knowledge/types';
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { relative, resolve } from 'node:path';

const log = baseLog.session.with('capture');

export type CaptureMode = 'session-end' | 'pre-compact' | 'turn-end';

interface ModeConfig {
  heading: string;
  minTurns: number;
}

const MODES: Record<CaptureMode, ModeConfig> = {
  'session-end': { heading: 'Session', minTurns: 1 },
  'pre-compact': { heading: 'Pre-Compact', minTurns: 5 },
  // A host with no session-end event saves at the end of a turn, once enough has built up.
  'turn-end': { heading: 'Session', minTurns: 10 }
};

// ── Transcript extractors ────────────────────────────────────────────

type Extractor = (transcriptPath: string) => TranscriptTurn[];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * A session whose first prompt runs a throwaway skill is a throwaway thread, follow-ups and all: none of it is kept.
 */
const asThread = (turns: TranscriptTurn[], opensThrowaway: (turn: TranscriptTurn) => boolean): TranscriptTurn[] => {
  const first = turns.find((turn) => turn.role === 'user' && !isCaveatOnly(turn.text));
  return first && opensThrowaway(first) ? turns.map((turn) => ({ ...turn, background: true })) : turns;
};

/** Flatten a Claude Code content block (string or structured array) into text. */
function claudeContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
    } else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

/**
 * Claude Code transcript extractor. Reads the JSONL transcript at the given
 * path and returns only the user/assistant text turns — tool results,
 * non-text blocks, system-reminders, and slash-command artefacts are
 * filtered out.
 */
const claudeExtractor: Extractor = (transcriptPath) => {
  const turns: TranscriptTurn[] = [];
  const fileContent = readFileSync(transcriptPath, 'utf-8');
  // Claude Code stamps the record that opens each prompt with who started it and what it ran, and every record until
  // the next prompt belongs to it. A transcript from a host that doesn't stamp is judged from its text instead.
  const stamped = fileContent.includes('"turnOrigin"');
  let background = false;
  for (const line of fileContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: unknown;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (!isRecord(entry)) continue;
    // Since 2.1.300, api-request records carry copies of the conversation's messages.
    if (typeof entry.type === 'string' && entry.type !== 'user' && entry.type !== 'assistant') continue;
    const msg = isRecord(entry.message) ? entry.message : entry;
    const role = typeof msg.role === 'string' ? msg.role : undefined;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = claudeContentToText(msg.content).trim();
    if (stamped && role === 'user' && typeof entry.turnOrigin === 'string') {
      const { origin } = entry;
      const run = unkeptRun(text, PLUGIN_NAME);
      const byPlugin = isRecord(origin) && origin.kind === 'plugin' && origin.name === PLUGIN_NAME && origin.asUser !== true;
      background = run !== undefined && (run.throwaway || byPlugin);
    }
    if (!text) continue;
    if (text.startsWith('<system-reminder>') || text.startsWith('<command-name>')) continue;

    // "<synthetic>" marks Claude Code's own notices (API errors, limits), not a model.
    const model = typeof msg.model === 'string' && !msg.model.startsWith('<') ? msg.model : undefined;
    // A lone local-command note is kept as a turn, so the cursor's turn count holds, and marked like a background run.
    const quiet = background || (role === 'user' && isCaveatOnly(text));
    turns.push(role === 'assistant' && model ? { role, text, model, background: quiet } : { role, text, background: quiet });
  }
  const opensThrowaway = (turn: TranscriptTurn) => unkeptRun(turn.text, PLUGIN_NAME)?.throwaway === true;
  if (stamped) {
    return asThread(turns, opensThrowaway);
  }
  const flags = backgroundByText(turns, PLUGIN_NAME);
  return asThread(turns.map((turn, index) => ({ ...turn, background: flags[index] })), opensThrowaway);
};

/**
 * Codex CLI rollout extractor. A rollout is JSONL, one record per line:
 * `response_item` records carrying `payload.type: "message"` and a role are the
 * turns, and each turn's `turn_context` record names the model behind it. Only
 * user/assistant text is a turn. Codex also writes the operator's project
 * instructions, its environment block, and every `$skill` expansion as
 * user-role messages, and its own preambles as `developer` — none of those is
 * something the operator said, so they are dropped like Claude's reminders.
 */
const CODEX_INJECTED_USER_PREFIXES = [
  '# AGENTS.md instructions',
  '<environment_context>',
  '<skill>',
  '<user_instructions>'
];

const CODEX_SKILL_NAME = /^<skill>\s*<name>([^<]*)<\/name>/;

const codexExtractor: Extractor = (transcriptPath) => {
  const turns: TranscriptTurn[] = [];
  let model: string | undefined;
  // A `$skill` expansion follows the operator's prompt that ran it; a throwaway skill's marks that prompt and its replies.
  let throwaway = false;
  for (const line of readFileSync(transcriptPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record: unknown;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(record) || !isRecord(record.payload)) continue;
    const { payload } = record;
    if (record.type === 'turn_context') {
      if (typeof payload.model === 'string') model = payload.model;
      continue;
    }
    if (record.type !== 'response_item' || payload.type !== 'message') continue;
    const role = payload.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = (Array.isArray(payload.content) ? payload.content : [])
      .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!text) continue;
    const skill = role === 'user' ? CODEX_SKILL_NAME.exec(text)?.[1] : undefined;
    if (skill !== undefined && isThrowawaySkill(skill, PLUGIN_NAME)) {
      throwaway = true;
      const prompt = turns.findLastIndex((turn) => turn.role === 'user');
      const opened = turns[prompt];
      if (opened) {
        turns[prompt] = { ...opened, background: true };
      }
    }
    if (role === 'user' && CODEX_INJECTED_USER_PREFIXES.some((prefix) => text.startsWith(prefix))) continue;
    if (role === 'user') {
      throwaway = false;
    }
    const turn: TranscriptTurn = role === 'assistant' && model ? { role, text, model } : { role, text };
    turns.push(throwaway ? { ...turn, background: true } : turn);
  }
  return asThread(turns, (turn) => turn.background === true);
};

/**
 * Antigravity transcript extractor. A transcript is JSONL, one step per line: the operator's turns are `USER_INPUT`
 * steps whose text sits inside `<USER_REQUEST>` (metadata blocks follow it), and the model's are `PLANNER_RESPONSE`
 * steps with `content` (empty when the step only calls tools). Tool results, injected context and the host's own
 * messages are other step types.
 */
const antigravityExtractor: Extractor = (transcriptPath) =>
  readFileSync(transcriptPath, 'utf-8')
    .split('\n')
    .flatMap((line): TranscriptTurn[] => {
      let step: unknown;
      try {
        step = JSON.parse(line);
      } catch {
        return [];
      }
      if (!isRecord(step) || typeof step.content !== 'string') return [];
      if (step.type === 'USER_INPUT') {
        const text = (/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(step.content)?.[1] ?? '').trim();
        return text ? [{ role: 'user', text }] : [];
      }
      const text = step.content.trim();
      if (step.type !== 'PLANNER_RESPONSE' || !text) return [];
      return typeof step.model === 'string'
        ? [{ role: 'assistant', text, model: step.model }]
        : [{ role: 'assistant', text }];
    });

const EXTRACTORS: Record<HostName, Extractor> = {
  claude: claudeExtractor,
  codex: codexExtractor,
  antigravity: antigravityExtractor
};

/** Render `cwd` as `~/<relative>` when under `$HOME`, else return unchanged. */
function homeRelative(cwd: string): string {
  if (!cwd) return 'unknown';
  const home = homedir();
  if (cwd === home) return '~';
  if (cwd.startsWith(`${home}/`)) return `~/${relative(home, cwd)}`;
  return cwd;
}

// ── Turn formatting ──────────────────────────────────────────────────

/**
 * Format a list of turns as a markdown-ish block. The per-turn cap stops one
 * oversized turn from devouring the budget. No trailing-window cap: incremental
 * capture writes only the turns appended since the last capture, so the batch
 * is naturally bounded by what happened since — and each turn is stored exactly
 * once. Oversized whole-batch slices are handled downstream by the compile
 * chunker, not by dropping turns here.
 */
function formatTurnList(turns: TranscriptTurn[]): string {
  return turns
    .map((turn) => {
      const role = turn.role === 'user' ? 'User' : 'Assistant';
      const kept = escapeTurnMarkers(turn.text.slice(0, KNOWLEDGE.MAX_TURN_CHARS));
      // A turn cut (or pasted) inside a code fence would swallow every block after it.
      const fence = (kept.match(/^\s*```/gm) ?? []).length % 2 === 1 ? '\n```' : '';
      const truncated =
        turn.text.length > KNOWLEDGE.MAX_TURN_CHARS
          ? `\n[… ${turn.text.length - KNOWLEDGE.MAX_TURN_CHARS} chars truncated]`
          : '';
      return `**${role}:** ${kept}${fence}${truncated}\n`;
    })
    .join('\n');
}

/** One-line briefing seeded on a session's first capture (first user turn). */
function briefingStub(turns: TranscriptTurn[]): string {
  const firstUser = turns.find((turn) => turn.role === 'user');
  // Redacted whole, before any cut, so a cut can never leave part of a token behind.
  const text = redactSecrets((firstUser?.text ?? turns[0]?.text ?? '').replace(/\s+/g, ' ').trim());
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

// ── Capture mutex ────────────────────────────────────────────────────

const LOCK_STALE_MS = 10_000;
const LOCK_RETRY_MS = 50;
// Codex kills a SessionEnd hook after 3 seconds, so the wait leaves room to defer instead.
const LOCK_MAX_WAIT_MS = 1_500;
const QUEUE_STEM = 'capture-pending';
const PENDING_FILE = `${QUEUE_STEM}.jsonl`;
const claimedFile = (): string => `${QUEUE_STEM}.${Date.now()}-${process.pid}.jsonl`;
const isClaimedFile = (name: string): boolean =>
  name !== PENDING_FILE && name.startsWith(`${QUEUE_STEM}.`) && name.endsWith('.jsonl');
const lockDirPath = (): string => resolve(FOLDERS.DATA, 'capture.lock');

/**
 * Cross-process mutex via atomic `mkdir`. Serializes the read-modify-write of
 * the session index + day-file append so two hooks firing for the same session
 * at once can't both read an empty cursor and both write a first-capture block.
 * A stale lock (a hook that crashed mid-capture) is stolen after LOCK_STALE_MS;
 * if the lock can't be taken within `maxWaitMs` the caller defers —
 * dropping a capture is worse than a once-in-a-blue-moon duplicate.
 *
 * Each holder writes a unique token into the lock dir; release only removes the
 * lock if that token still matches. Without this, a holder that overran
 * LOCK_STALE_MS and got its lock stolen would, on its own release, delete the
 * *stealer's* lock — letting a third process run concurrently (ABA race).
 */
async function acquireCaptureLock(maxWaitMs = LOCK_MAX_WAIT_MS): Promise<(() => Promise<void>) | null> {
  const lockDir = lockDirPath();
  await mkdir(FOLDERS.DATA, { recursive: true }); // ensure lock's parent exists
  const deadline = Date.now() + maxWaitMs;
  const ownerFile = resolve(lockDir, 'owner');
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  // Unconditional removal — only used when stealing a stale lock we don't own.
  const forceRelease = async () => {
    await rm(lockDir, { recursive: true, force: true }).catch(() => {});
  };
  // Ownership-checked removal — our own release, safe against a prior steal.
  const release = async () => {
    const current = await readFile(ownerFile, 'utf-8').catch(() => null);
    if (current === token) {
      await forceRelease();
    }
  };
  for (;;) {
    try {
      await mkdir(lockDir);
      await writeFile(ownerFile, token, 'utf-8');
      return release;
    } catch {
      const age = await stat(lockDir)
        .then((s) => Date.now() - s.mtimeMs)
        .catch(() => null);
      // Gone between the mkdir and the stat: its holder released it, so try the mkdir again rather than steal.
      if (age === null) {
        if (Date.now() >= deadline) {
          return null;
        }
        continue;
      }
      if (age > LOCK_STALE_MS) {
        await forceRelease(); // steal: the dir isn't ours, so remove it unconditionally
        continue;
      }
      if (Date.now() >= deadline) {
        return null;
      }
      await new Promise((resolveFn) => setTimeout(resolveFn, LOCK_RETRY_MS));
    }
  }
}

// ── Public surface ───────────────────────────────────────────────────

export interface CaptureSessionOpts {
  transcriptPath: string;
  cwd: string;
  sessionId: string;
  mode: CaptureMode;
  format?: HostName;
}

export type CaptureSessionReason =
  | 'not-initialized'
  | 'no-transcript'
  | 'no-new-turns'
  | 'too-few-turns'
  | 'empty-after-redaction'
  | 'background-only'
  | 'deferred';

export type CaptureSessionResult =
  | { saved: true; turns: number; path: string; filename: string }
  | { saved: false; reason: CaptureSessionReason; turns?: number; detail?: string };

export async function captureSession(opts: CaptureSessionOpts): Promise<CaptureSessionResult> {
  const { mode } = opts;
  if (!isInitialized()) {
    log.info(`skip (${mode}) — /${PLUGIN_NAME}:init not run yet`);
    return { saved: false, reason: 'not-initialized' };
  }

  if (!opts.transcriptPath || !existsSync(opts.transcriptPath)) {
    log.warn(`skip (${mode}) — no transcript at ${opts.transcriptPath}`);
    return { saved: false, reason: 'no-transcript' };
  }

  // Resume-safe dedup: write only the turns appended since this session was
  // last captured. The cursor lives in the session index, keyed by sessionId,
  // so a session resumed on a later day still resolves to the right offset.
  // Hold the capture mutex across the whole read-modify-write: load the index,
  // diff, append the block, and save the cursor as one atomic unit so two
  // concurrent hooks can't both write a first-capture block for this session.
  // A lock that cannot be taken in time is not skipped past: the request is
  // queued in the pending file and the next capture to hold the lock runs it.
  const release = await acquireCaptureLock();
  if (!release) {
    await appendFile(resolve(FOLDERS.DATA, PENDING_FILE), `${JSON.stringify(opts)}\n`, 'utf-8');
    log.warn(`deferred (${mode}) [${opts.sessionId}] — capture lock held; queued for the next capture`);
    return { saved: false, reason: 'deferred' };
  }
  try {
    await drainPending();
    return await captureUnderLock(opts);
  } finally {
    await release();
  }
}

const claimPendingQueue = async (): Promise<void> => {
  const pendingPath = resolve(FOLDERS.DATA, PENDING_FILE);
  if (existsSync(pendingPath)) {
    await rename(pendingPath, resolve(FOLDERS.DATA, claimedFile()));
  }
};

const claimedQueues = async (): Promise<string[]> =>
  (await readdir(FOLDERS.DATA).catch((): string[] => [])).filter(isClaimedFile).sort();

async function drainPending(): Promise<void> {
  await claimPendingQueue();
  for (const name of await claimedQueues()) {
    const claimedPath = resolve(FOLDERS.DATA, name);
    const lines = (await readFile(claimedPath, 'utf-8')).split('\n').filter((line) => line.trim());
    for (const line of lines) {
      // A live drain keeps its lock fresh, so only a dead one is judged stale and has its claimed queue replayed.
      await utimes(lockDirPath(), new Date(), new Date()).catch(() => {});
      try {
        const queued = JSON.parse(line) as CaptureSessionOpts;
        if (!existsSync(queued.transcriptPath)) continue;
        const result = await captureUnderLock(queued);
        log.info(
          `drained (${queued.mode}) [${queued.sessionId}] — ${result.saved ? `saved ${result.turns} turns` : result.reason}`
        );
      } catch (err) {
        log.warn(`dropped a queued capture that could not run: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await rm(claimedPath, { force: true });
  }
}

/**
 * Drain whatever an earlier capture could not write; a no-op when nothing is queued. It never waits for the lock.
 */
export async function drainDeferredCaptures(): Promise<void> {
  if (!isInitialized()) {
    return;
  }
  if (!existsSync(resolve(FOLDERS.DATA, PENDING_FILE)) && (await claimedQueues()).length === 0) {
    return;
  }
  const release = await acquireCaptureLock(0);
  if (!release) return;
  try {
    await drainPending();
  } finally {
    await release();
  }
}

// ── Open conversations ───────────────────────────────────────────────

/**
 * Conversations a host with no session-end event has had in this home, kept until their transcript is saved: the
 * drain at every host's session start and session end saves what a turn-end capture never reached (a short
 * conversation, an abandoned one, a turn that ended on a refusal).
 */
interface OpenConversation {
  transcriptPath: string;
  cwd: string;
  format: HostName;
  /** The transcript's size when it was last saved or found to hold nothing new. */
  ackedSize: number;
}

/**
 * A transcript written to more recently than this may be mid-turn. A live conversation saved after it goes quiet
 * loses nothing: the cursor carries its later turns into the next save.
 */
const ACTIVE_MS = 2 * 60_000;
const RETIRE_MS = 14 * 24 * 60 * 60_000;
/** The drain runs inside a session hook, so what it can't reach waits for the next one. */
const DRAIN_BUDGET_MS = 3_000;

const conversationsPath = (): string => resolve(FOLDERS.DATA, 'conversations', 'open.json');

const readConversations = async (): Promise<Record<string, OpenConversation>> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(conversationsPath(), 'utf-8'));
    return isRecord(parsed) ? (parsed as Record<string, OpenConversation>) : {};
  } catch {
    return {};
  }
};

/** Add a conversation to the open list when it isn't there yet; the lock is taken only to add one. */
export async function recordConversation(
  conversation: { sessionId?: string; transcriptPath?: string; cwd?: string },
  format: HostName
): Promise<void> {
  const { sessionId, transcriptPath } = conversation;
  if (!isInitialized() || !sessionId || !transcriptPath || sessionId in (await readConversations())) {
    return;
  }
  const release = await acquireCaptureLock(0);
  if (!release) return;
  try {
    const open = await readConversations();
    if (!(sessionId in open)) {
      writeJsonAtomic(conversationsPath(), {
        ...open,
        [sessionId]: { transcriptPath, cwd: conversation.cwd ?? '', format, ackedSize: 0 }
      });
    }
  } finally {
    await release();
  }
}

/**
 * Save every open conversation that has gone quiet with turns not yet saved, the oldest first, within the budget;
 * then retire one idle for two weeks with nothing left to save, and drop one whose transcript is gone.
 */
export async function drainOpenConversations(now = Date.now()): Promise<void> {
  if (!isInitialized() || !existsSync(conversationsPath())) {
    return;
  }
  const release = await acquireCaptureLock(0);
  if (!release) return;
  try {
    const open = await readConversations();
    const seen = await Promise.all(
      Object.entries(open).map(async ([sessionId, conversation]) => ({
        sessionId,
        conversation,
        file: await stat(conversation.transcriptPath).catch(() => null)
      }))
    );
    const quietWithNewTurns = seen
      .flatMap((entry) => (entry.file ? [{ ...entry, file: entry.file }] : []))
      .filter(({ conversation, file }) => file.size !== conversation.ackedSize && now - file.mtimeMs >= ACTIVE_MS)
      .sort((a, b) => a.file.mtimeMs - b.file.mtimeMs);
    const deadline = Date.now() + DRAIN_BUDGET_MS;
    const acked = new Map<string, number>();
    for (const { sessionId, conversation, file } of quietWithNewTurns) {
      if (Date.now() > deadline) break;
      await utimes(lockDirPath(), new Date(), new Date()).catch(() => {});
      const result = await captureUnderLock({
        transcriptPath: conversation.transcriptPath,
        cwd: conversation.cwd,
        sessionId,
        mode: 'session-end',
        format: conversation.format
      }).catch((err: unknown) => {
        log.warn(`open conversation [${sessionId}] not saved: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      });
      if (result?.saved || result?.reason === 'no-new-turns') {
        acked.set(sessionId, file.size);
      }
    }
    const kept = Object.fromEntries(
      seen.flatMap(({ sessionId, conversation, file }): [string, OpenConversation][] => {
        if (!file) return [];
        const ackedSize = acked.get(sessionId) ?? conversation.ackedSize;
        const retired = ackedSize === file.size && now - file.mtimeMs >= RETIRE_MS;
        return retired ? [] : [[sessionId, { ...conversation, ackedSize }]];
      })
    );
    writeJsonAtomic(conversationsPath(), kept);
  } finally {
    await release();
  }
}

/**
 * The last capture's pending block, recorded when the day file holds it at its saved offset and dropped otherwise;
 * a block cut short mid-append is trimmed, so the retry's block starts on a clean line.
 */
async function settlePending(index: SessionIndex): Promise<SessionIndex> {
  const { pending, ...settled } = index;
  if (!pending) {
    return index;
  }
  const dayPath = resolve(FOLDERS.SESSIONS, pending.file);
  const day = await readFile(dayPath).catch(() => null);
  if (day === null) {
    return settled;
  }
  // Compared as bytes: a write cut inside a character decodes to a replacement character that matches nothing.
  const written = day.subarray(pending.offset);
  const header = Buffer.from(pending.header, 'utf-8');
  const startsWithHeader = written.subarray(0, header.length).equals(header);
  if (day.length >= pending.offset + pending.bytes && startsWithHeader) {
    return recordCapture(settled, pending.capture);
  }
  if (written.length > 0 && (startsWithHeader || header.subarray(0, written.length).equals(written))) {
    await truncate(dayPath, pending.offset);
  }
  return settled;
}

async function captureUnderLock(opts: CaptureSessionOpts): Promise<CaptureSessionResult> {
  const { mode } = opts;
  const format = opts.format ?? 'claude';
  const turns = EXTRACTORS[format](opts.transcriptPath);
  const cfg = MODES[mode];
  {
    const loaded = await loadIndex();
    const index = adoptLegacyKey(await settlePending(loaded), opts.sessionId);
    if (index !== loaded) await saveIndex(index);
    const prior = index.sessions[opts.sessionId] ?? null;
    const diff = diffTurns(turns, prior);

    if (diff.newTurns.length === 0) {
      log.info(`skip (${mode}) — no new turns since last capture (cursor ${prior?.captured_turns ?? 0})`);
      return { saved: false, reason: 'no-new-turns', turns: 0 };
    }
    // A skip below leaves the cursor where it was, so these turns are offered again with the next ones.
    const kept = diff.newTurns.filter((turn) => !turn.background);
    if (kept.length === 0) {
      log.info(`skip (${mode}) — only this plugin's background runs`);
      return { saved: false, reason: 'background-only', turns: diff.newTurns.length };
    }
    if (kept.length < cfg.minTurns) {
      log.info(`skip (${mode}) — ${kept.length} new turns (min ${cfg.minTurns})`);
      return { saved: false, reason: 'too-few-turns', turns: kept.length };
    }
    if (diff.reanchored) {
      log.warn(
        `(${mode}) [${opts.sessionId}] cursor anchor mismatch — transcript rewritten; re-anchoring at turn ${diff.from}`
      );
    }

    const redacted = redactSecrets(formatTurnList(kept));
    if (!redacted.trim()) {
      log.info(`skip (${mode}) — empty after redaction`);
      return { saved: false, reason: 'empty-after-redaction', turns: diff.newTurns.length };
    }

    const today = todayDate();
    const filename = `${today}.md`;
    const logPath = resolve(FOLDERS.SESSIONS, filename);

    await mkdir(FOLDERS.SESSIONS, { recursive: true });
    if (!existsSync(logPath)) {
      await writeFile(logPath, `# Session Log: ${today}\n\n`, 'utf-8');
    }

    const source = homeRelative(opts.cwd);
    const models = new Set(kept.flatMap((turn) => (turn.model ? [turn.model] : [])));
    const header = formatEntryHeader({
      heading: cfg.heading,
      time: nowTime(),
      sessionId: opts.sessionId,
      date: today,
      source,
      from: diff.from,
      to: diff.to,
      harness: format,
      model: [...models].join(', '),
      continues: prior && diff.from !== 1 ? prior.first_seen : undefined,
      reanchored: diff.reanchored
    });
    const block = `${header}\n\n${redacted}${ENTRY_SEPARATOR}`;
    const capture: CaptureEvent = {
      sessionId: opts.sessionId,
      date: today,
      cwd: source,
      from: diff.from,
      to: diff.to,
      lastTurnFp: fingerprintTurn(turns[turns.length - 1]),
      briefingStub: briefingStub(kept)
    };
    await saveIndex({
      ...index,
      pending: { file: filename, offset: (await stat(logPath)).size, bytes: Buffer.byteLength(block), header, capture }
    });
    await appendFile(logPath, block, 'utf-8');
    await saveIndex(recordCapture(index, capture));

    log.info(`saved turns ${diff.from}–${diff.to} → ${filename} (${mode})`);
    return { saved: true, turns: diff.newTurns.length, path: logPath, filename };
  }
}
