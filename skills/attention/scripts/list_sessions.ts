#!/usr/bin/env bun
/**
 * List the sessions active in the last N hours on every host (Claude Code, Codex, Antigravity), each with the
 * command that resumes it, as JSON sorted by last activity (most recent first). Read-only, no network. Run with `bun`.
 *
 * Usage: bun list_sessions.ts [--hours 24] [--scope <path>[,<path>...]|all] [--brief]
 *
 * --brief prints one line per session (id, host, age, branch, what it is about, its latest ask) instead of JSON.
 */
import { readSessions } from '../../../src/hosts/sessions';
import { sessionInfo, toLocalIsoMinutes, type SessionInfo } from '../../../src/sessions/info';
import { dirname, resolve } from 'node:path';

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
  .map((session) => sessionInfo(session, now))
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
