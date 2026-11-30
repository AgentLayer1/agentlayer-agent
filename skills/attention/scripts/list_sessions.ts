#!/usr/bin/env bun
/**
 * List the sessions active in the last N hours on every host (Claude Code, Codex, Antigravity), each with the
 * command that resumes it, as JSON sorted by last activity (most recent first). Read-only, no network. Run with `bun`.
 *
 * Usage: bun list_sessions.ts [--hours 24] [--scope <path>[,<path>...]|all] [--brief]
 *
 * --brief prints one line per session (id, host, age, branch, what it is about, its latest ask) instead of JSON.
 */
import { UNKEPT_RUNS } from '../../../mods/shared/background';
import type { HostName } from '../../../src/hosts/contract';
import { type HostSession, readSessions } from '../../../src/hosts/sessions';
import { pluginName } from '../../../src/shared/naming';
import { dirname, resolve } from 'node:path';

const USER_SNIPPET = 400;
const ASSISTANT_SNIPPET = 1500;
const CHECKPOINT_SNIPPET = 4000;
const RECENT_USER_MSGS = 3;

interface SessionInfo {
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

/** Parse `--key value` and `--key=value` flags into a map. */
const readFlags = (argv: readonly string[]): Map<string, string> => {
  const flags = new Map<string, string>();
  argv.forEach((token, index) => {
    if (!token.startsWith('--')) {
      return;
    }
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flags.set(token.slice(2, eq), token.slice(eq + 1));
      return;
    }
    const next = argv[index + 1];
    flags.set(token.slice(2), next !== undefined && !next.startsWith('--') ? next : '');
  });
  return flags;
};

/** Local-timezone ISO timestamp with minute precision (e.g. 2026-06-13T16:50+08:00). */
const toLocalIsoMinutes = (date: Date): string => {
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

/**
 * A prompt the heartbeat sends: a look, a brain refresh, or the /clear before one. A Claude Code session holding only
 * these is the heartbeat's own tab, not work waiting on anyone.
 */
const HEARTBEAT_COMMANDS = UNKEPT_RUNS.filter((run) => !run.throwaway).map((run) => ({
  command: `/${pluginName()}:${run.skill}`,
  args: run.args
}));

const isHeartbeatPrompt = (prompt: string): boolean =>
  prompt === '/clear' ||
  HEARTBEAT_COMMANDS.some(({ command, args }) =>
    args === undefined ? prompt === command || prompt.startsWith(`${command} `) : prompt === `${command} ${args}`
  );

const isHeartbeatSession = (session: HostSession): boolean => {
  const prompts = session.turns.filter((turn) => turn.role === 'user').map((turn) => turn.text.trim());
  return session.host === 'claude' && prompts.length > 0 && prompts.every(isHeartbeatPrompt);
};

const buildInfo = (session: HostSession, now: number): SessionInfo => {
  const prompts = session.turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);
  const replies = session.turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.text);
  const checkpointAt = session.turns.findLastIndex((turn) => turn.role === 'assistant' && isCheckpoint(turn.text));
  const checkpoint = session.turns[checkpointAt];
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
      ? session.turns.slice(checkpointAt + 1).filter((turn) => turn.role === 'user').length
      : null,
    user_turns: prompts.length,
    started: session.started,
    last_timestamp: session.lastTimestamp,
    last_active: toLocalIsoMinutes(new Date(session.lastActive)),
    minutes_ago: Math.floor((now - session.lastActive) / 60_000),
    resume: session.resume
  };
};

const flags = readFlags(process.argv.slice(2));
const hoursFlag = flags.get('hours');
const hours =
  hoursFlag !== undefined && !Number.isNaN(Number.parseFloat(hoursFlag)) ? Number.parseFloat(hoursFlag) : 24;
// Multiple roots (comma-separated) because the agent HOME and the code repos
// live in separate trees — a single cwd-rooted scope would go blind to one or
// the other. Worktrees come free: they're siblings named <repo>-<slug>, which
// the scope match already covers on every host. The default is built in-process (a
// pre-filled --scope): cwd and env reach a native process in native form,
// while a shell-expanded $PWD arrives POSIX-form under Git Bash on Windows
// and resolves against the wrong drive.
const agentHome = process.env.AGENT_HOME?.trim();
const codePath = process.env.AGENT_CODE_PATH?.trim();
const defaultScope = [process.cwd(), agentHome, codePath && dirname(codePath)]
  .filter((path): path is string => Boolean(path))
  .join(',');
const scopeFlag = flags.get('scope');
const scopes =
  scopeFlag === 'all'
    ? null
    : [
        ...new Set(
          (scopeFlag || defaultScope)
            .split(',')
            .map((path) => path.trim())
            .filter(Boolean)
            .map((path) => resolve(path))
        )
      ];
const now = Date.now();

const sessions = readSessions({ since: now - hours * 3600 * 1000, scopes })
  .filter((session) => !isHeartbeatSession(session))
  .map((session) => buildInfo(session, now))
  .filter((info) => info.user_turns > 0); // hook-only / empty shells, nothing to resume

const oneLine = (text: string | null | undefined, limit: number): string => {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

const briefLine = (info: SessionInfo): string =>
  [
    info.session_id.slice(0, 8),
    info.host,
    `${info.minutes_ago}m ago`,
    info.git_branch ?? '-',
    oneLine(info.title ?? info.first_user_msg, 90),
    `latest: ${oneLine(info.recent_user_msgs.at(-1) ?? info.first_user_msg, 140)}`
  ].join(' · ');

process.stdout.write(
  flags.has('brief')
    ? `${sessions.map(briefLine).join('\n')}\n`
    : JSON.stringify(
        {
          generated_at: toLocalIsoMinutes(new Date(now)),
          scope: scopes?.join(',') ?? 'all',
          window_hours: hours,
          count: sessions.length,
          sessions
        },
        null,
        1
      )
);
