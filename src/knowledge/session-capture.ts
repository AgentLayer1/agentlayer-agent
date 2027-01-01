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
import { FOLDERS, KNOWLEDGE, PLUGIN_NAME, isInitialized } from '@/config';
import { isHostName, type HostName } from '@/hosts/contract';
import { EXTRACTORS } from '@/hosts/transcripts';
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
import { appendFile, link, LinkRefused, mkdir, rename, rm, truncate, writeFile } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { log as baseLog } from '@/shared/log';
import { writeJsonAtomic } from '@/shared/utils';
import type { CaptureEvent, SessionIndex, TranscriptTurn } from '@/knowledge/types';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat, utimes } from 'node:fs/promises';
import { homedir } from 'node:os';
import { relative, resolve } from 'node:path';

const log = baseLog.session.with('capture');

export type CaptureMode = 'session-end' | 'pre-compact' | 'turn-end';

interface ModeConfig {
  heading: string;
  minTurns: number;
  /** The host event that saved a block, as its header names it. */
  via: string;
}

const MODES: Record<CaptureMode, ModeConfig> = {
  'session-end': { heading: 'Session', minTurns: 1, via: 'session end' },
  'pre-compact': { heading: 'Pre-Compact', minTurns: 5, via: 'pre-compact' },
  // A host with no session-end event saves at the end of a turn, once enough has built up.
  'turn-end': { heading: 'Session', minTurns: 10, via: 'turn end' }
};

/**
 * How a capture reached the day file other than straight from its host's event: drained from the waiting list of
 * conversations a host never ended, or replayed from the queue of captures that met a held lock.
 */
type CaptureRoute = 'waiting-list' | 'queue';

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
      const role = turn.injected ? 'Host' : turn.role === 'user' ? 'User' : 'Assistant';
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
const lockDirPath = (): string => resolve(FOLDERS.CAPTURE, 'capture.lock');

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
  await mkdir(FOLDERS.CAPTURE, { recursive: true }); // ensure lock's parent exists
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
  route?: CaptureRoute;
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
    await appendFile(resolve(FOLDERS.CAPTURE, PENDING_FILE), `${JSON.stringify(opts)}\n`, 'utf-8');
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
  const pendingPath = resolve(FOLDERS.CAPTURE, PENDING_FILE);
  if (existsSync(pendingPath)) {
    await rename(pendingPath, resolve(FOLDERS.CAPTURE, claimedFile()));
  }
};

const claimedQueues = async (): Promise<string[]> =>
  (await readdir(FOLDERS.CAPTURE).catch((): string[] => [])).filter(isClaimedFile).sort();

const queuedCapture = (line: string): CaptureSessionOpts | undefined => {
  try {
    return JSON.parse(line) as CaptureSessionOpts;
  } catch {
    log.warn("dropped a queued capture that doesn't parse");
    return undefined;
  }
};

async function drainPending(): Promise<void> {
  await claimPendingQueue();
  for (const name of await claimedQueues()) {
    const claimedPath = resolve(FOLDERS.CAPTURE, name);
    const lines = (await readFile(claimedPath, 'utf-8')).split('\n').filter((line) => line.trim());
    const unsaved: string[] = [];
    for (const line of lines) {
      // A live drain keeps its lock fresh, so only a dead one is judged stale and has its claimed queue replayed.
      await utimes(lockDirPath(), new Date(), new Date()).catch(() => {});
      const queued = queuedCapture(line);
      if (!queued || !existsSync(queued.transcriptPath)) continue;
      try {
        const result = await captureUnderLock({ ...queued, route: 'queue' });
        log.info(
          `drained (${queued.mode}) [${queued.sessionId}] — ${result.saved ? `saved ${result.turns} turns` : result.reason}`
        );
      } catch (err) {
        // The operator can clear a refused link; nothing else that fails here would go differently next time.
        const kept = err instanceof LinkRefused;
        if (kept) {
          unsaved.push(line);
        }
        log.warn(`${kept ? 'kept' : 'dropped'} a queued capture that could not run: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // The cursor skips what a capture already saved, so one kept here is safe to run again.
    await (unsaved.length > 0 ? writeFile(claimedPath, `${unsaved.join('\n')}\n`) : rm(claimedPath, { force: true }));
  }
}

/**
 * Drain whatever an earlier capture could not write; a no-op when nothing is queued. It never waits for the lock.
 */
export async function drainDeferredCaptures(): Promise<void> {
  if (!isInitialized()) {
    return;
  }
  if (!existsSync(resolve(FOLDERS.CAPTURE, PENDING_FILE)) && (await claimedQueues()).length === 0) {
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

const conversationsDir = (): string => resolve(FOLDERS.CAPTURE, 'conversations');
const conversationFile = (sessionId: string): string =>
  resolve(conversationsDir(), `${encodeURIComponent(sessionId)}.json`);
/** The one list every conversation shared before each got its own file; the drain splits a leftover one. */
const SHARED_LIST = 'open.json';

/** A file's JSON, or null for one that can't be read or parsed, which is left for a later drain. */
const readJson = (path: string): Promise<unknown> =>
  readFile(path, 'utf-8')
    .then((text): unknown => JSON.parse(text))
    .catch(() => null);

const errorCode = (err: unknown): unknown => (err instanceof Error && 'code' in err ? err.code : undefined);

const isConversation = (value: unknown): value is OpenConversation =>
  isRecord(value) &&
  typeof value.transcriptPath === 'string' &&
  typeof value.cwd === 'string' &&
  typeof value.format === 'string' &&
  isHostName(value.format) &&
  typeof value.ackedSize === 'number';

/** Write a conversation's file only when it doesn't exist yet: a hard link fails on an existing name, so no lock. */
const createConversation = async (sessionId: string, conversation: OpenConversation): Promise<void> => {
  const target = conversationFile(sessionId);
  const draft = `${target}.${process.pid}-${Date.now()}.tmp`;
  await mkdir(conversationsDir(), { recursive: true });
  await writeFile(draft, JSON.stringify(conversation, null, 2));
  try {
    await link(draft, target);
  } catch (err) {
    if (errorCode(err) !== 'EEXIST') {
      throw err;
    }
  } finally {
    await rm(draft, { force: true });
  }
};

const splitSharedList = async (): Promise<void> => {
  const shared = resolve(conversationsDir(), SHARED_LIST);
  const parsed: unknown = await readJson(shared);
  if (!isRecord(parsed)) {
    return;
  }
  await Promise.all(
    Object.entries(parsed).flatMap(([sessionId, conversation]) =>
      isConversation(conversation) ? [createConversation(sessionId, conversation)] : []
    )
  );
  await rm(shared, { force: true });
};

/** Every recorded conversation; a file being written, or unreadable, waits for the next drain. */
const readConversations = async (): Promise<{ sessionId: string; conversation: OpenConversation }[]> => {
  const names = (await readdir(conversationsDir())).filter((name) => name.endsWith('.json') && name !== SHARED_LIST);
  const read = await Promise.all(
    names.map(async (name) => {
      const parsed: unknown = await readJson(resolve(conversationsDir(), name));
      return isConversation(parsed)
        ? [{ sessionId: decodeURIComponent(name.slice(0, -'.json'.length)), conversation: parsed }]
        : [];
    })
  );
  return read.flat();
};

/** Record a conversation the first time one of its hooks fires, in a file of its own. */
export async function recordConversation(
  conversation: { sessionId?: string; transcriptPath?: string; cwd?: string },
  format: HostName
): Promise<void> {
  const { sessionId, transcriptPath } = conversation;
  if (!isInitialized() || !sessionId || !transcriptPath || existsSync(conversationFile(sessionId))) {
    return;
  }
  await createConversation(sessionId, { transcriptPath, cwd: conversation.cwd ?? '', format, ackedSize: 0 });
}

/**
 * Save every open conversation that has gone quiet with turns not yet saved, the oldest first, within the budget;
 * then retire one idle for two weeks with nothing left to save, and drop one whose transcript is gone.
 */
export async function drainOpenConversations(now = Date.now()): Promise<void> {
  if (!isInitialized() || !existsSync(conversationsDir())) {
    return;
  }
  const release = await acquireCaptureLock(0);
  if (!release) return;
  try {
    await splitSharedList();
    const seen = await Promise.all(
      (await readConversations()).map(async ({ sessionId, conversation }) => {
        const file = await stat(conversation.transcriptPath).catch((err: unknown) =>
          errorCode(err) === 'ENOENT' ? ('gone' as const) : null
        );
        return { sessionId, conversation, file };
      })
    );
    const quietWithNewTurns = seen
      .flatMap((entry) => (entry.file && entry.file !== 'gone' ? [{ ...entry, file: entry.file }] : []))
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
        format: conversation.format,
        route: 'waiting-list'
      }).catch((err: unknown) => {
        log.warn(`open conversation [${sessionId}] not saved: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      });
      if (result?.saved || result?.reason === 'no-new-turns' || result?.reason === 'background-only') {
        acked.set(sessionId, file.size);
      }
    }
    await Promise.all(
      seen.map(async ({ sessionId, conversation, file }) => {
        // A transcript that can't be read for another reason (a permission, a slow mount) keeps its record.
        if (file === null) {
          return;
        }
        const ackedSize = acked.get(sessionId) ?? conversation.ackedSize;
        if (file === 'gone' || (ackedSize === file.size && now - file.mtimeMs >= RETIRE_MS)) {
          await rm(conversationFile(sessionId), { force: true });
        } else if (ackedSize !== conversation.ackedSize) {
          writeJsonAtomic(conversationFile(sessionId), { ...conversation, ackedSize });
        }
      })
    );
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
      via: opts.route === 'waiting-list' ? 'waiting list' : opts.route === 'queue' ? `${cfg.via}, queued` : cfg.via,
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
