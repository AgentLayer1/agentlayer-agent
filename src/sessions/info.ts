import type { HostName } from '@/hosts/contract';
import type { HostSession } from '@/hosts/sessions';

const USER_SNIPPET = 400;
const ASSISTANT_SNIPPET = 1500;
const CHECKPOINT_SNIPPET = 4000;
const RECENT_USER_MSGS = 3;

/** One session as the radar and the roster read it: what it is about, where it left off, and how to resume it. */
export interface SessionInfo {
  session_id: string;
  host: HostName;
  file: string;
  title: string | null;
  cwd: string | null;
  git_branch: string | null;
  first_user_msg: string | null;
  recent_user_msgs: string[];
  last_assistant_text: string | null;
  last_checkpoint: string | null;
  turns_since_checkpoint: number | null;
  user_turns: number;
  started: string | null;
  last_timestamp: string | null;
  last_active: string;
  minutes_ago: number;
  resume: string;
}

/** Local-timezone ISO timestamp with minute precision (e.g. 2026-06-13T16:50+08:00). */
export const toLocalIsoMinutes = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}` +
    `${sign}${pad(Math.floor(absMinutes / 60))}:${pad(absMinutes % 60)}`
  );
};

/** Truncate by Unicode code point (matches Python string slicing, not UTF-16 units). */
const clip = (text: string, max: number): string => [...text].slice(0, max).join('');

/**
 * A checkpoint reply is the attention checklist: a `✓` step line plus a `▶` now, `▷ next:` or `★` line.
 * A checkpoint-all report carries the same lines under its `## ` bucket headings, which a single
 * checkpoint never has, and is every session's work rather than this one's. The dashboard's
 * `radarSummary` (src/status/radar-refs.ts) reads the same glyphs.
 */
const isCheckpoint = (text: string): boolean =>
  /^✓ /m.test(text) && /^(?:▶ |▷ next:|★ )/m.test(text) && !/^## /m.test(text);

/** Text on one line, cut to `limit` with an ellipsis; empty when there is none. */
export const oneLine = (text: string | null | undefined, limit: number): string => {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

/** A session's summary, as of `now` (epoch ms). */
export const sessionInfo = (session: HostSession, now: number): SessionInfo => {
  // What capture never keeps (the heartbeat's looks and refreshes, an ask's exchange) never reaches the radar either: a
  // session made only of it has no prompt left and drops out.
  const turns = session.turns.filter((turn) => !turn.background);
  const prompts = turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);
  const replies = turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.text);
  const checkpointAt = turns.findLastIndex((turn) => turn.role === 'assistant' && isCheckpoint(turn.text));
  const checkpoint = turns[checkpointAt];
  return {
    session_id: session.id,
    host: session.host,
    file: session.file,
    title: session.title,
    cwd: session.cwd,
    git_branch: session.branch,
    first_user_msg: prompts.length > 0 ? clip(prompts[0], USER_SNIPPET) : null,
    recent_user_msgs: prompts.slice(-RECENT_USER_MSGS).map((prompt) => clip(prompt, USER_SNIPPET)),
    last_assistant_text: replies.length > 0 ? clip(replies[replies.length - 1], ASSISTANT_SNIPPET) : null,
    last_checkpoint: checkpoint ? clip(checkpoint.text, CHECKPOINT_SNIPPET) : null,
    turns_since_checkpoint: checkpoint
      ? turns.slice(checkpointAt + 1).filter((turn) => turn.role === 'user').length
      : null,
    user_turns: prompts.length,
    started: session.started,
    last_timestamp: session.lastTimestamp,
    last_active: toLocalIsoMinutes(new Date(session.lastActive)),
    minutes_ago: Math.floor((now - session.lastActive) / 60_000),
    resume: session.resume
  };
};
