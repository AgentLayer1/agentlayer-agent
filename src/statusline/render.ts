/**
 * The footer a session shows: two lines in Claude Code, the same on one in Codex and Antigravity (`oneRow`).
 *
 * Line one: model with its effort level, folder (a `file://` link), git branch, and a word on the home's heartbeat when
 * it stopped or waits for a runner. Line two: a context bar with the percentage, session cost with the hourly rate,
 * elapsed time, and the Pro/Max rate-limit windows (Antigravity's quota buckets) with the time until each resets, when
 * the host reports them. Pure given `now`: the payload is the host's status-line JSON and the branch is looked up by the
 * caller.
 *
 * Ported from the bash status line in trailofbits/claude-code-config
 * (https://github.com/trailofbits/claude-code-config), credit to Trail of Bits.
 */
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HEALTH, healthOf, type HealthInput } from '../../mods/heartbeat/contract';
import { ANSI, paint } from '@/shared/ansi';

/**
 * Claude Code's status-line JSON. Antigravity sends the same shape with its cost as `cost.total_usd`, its limits
 * as `quota`, and the effort already in the model's name.
 */
export interface StatusLinePayload {
  model?: { display_name?: string };
  effort?: { level?: string };
  cwd?: string;
  workspace?: { current_dir?: string; project_dir?: string };
  cost?: { total_cost_usd?: number; total_usd?: number; total_duration_ms?: number };
  context_window?: {
    used_percentage?: number | null;
    context_window_size?: number;
    current_usage?: {
      input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    } | null;
  };
  rate_limits?: { five_hour?: RateLimitWindow; seven_day?: RateLimitWindow };
  /** Antigravity's quota buckets by id; a bucket that reports an amount rather than a fraction shows nothing. */
  quota?: Record<string, { remaining_fraction?: number; reset_time?: string; disabled?: boolean }>;
}

interface RateLimitWindow {
  used_percentage?: number;
  /** Unix epoch seconds. */
  resets_at?: number;
}

export type Theme = 'dark' | 'light';

export interface StatusLineOptions {
  /** The current git branch, empty or absent outside a repository. */
  branch?: string;
  /** Leads line one; the agent's own emoji when the home names one. */
  emoji?: string;
  /** The terminal's appearance; dark when unknown. */
  theme?: Theme;
  /** Epoch milliseconds the reset countdowns count from. */
  now?: number;
  /** The home's heartbeat view, as far as its health and what waits for a runner; absent outside a home. */
  heartbeat?: StatusLineHeartbeat | null;
  /** Everything on one line, where a second row is cut off or crowds the prompt; a cost of zero is left out. */
  oneRow?: boolean;
}

export interface StatusLineHeartbeat extends HealthInput {
  readonly waiting: readonly string[];
}

interface Palette {
  text: string;
  folder: string;
  branch: string;
}

/** White and the bright hues wash out on a light background; the rest read on both. */
const PALETTES: Record<Theme, Palette> = {
  dark: { text: ANSI.white, folder: ANSI.brightBlue, branch: ANSI.brightCyan },
  light: { text: ANSI.defaultForeground, folder: ANSI.blue, branch: ANSI.cyan }
};
const SEP = paint('│', ANSI.dim);
const BAR_WIDTH = 12;

/** Green under half, yellow to 79%, red from 80%: the same scale for context and rate limits. */
const usageColor = (percent: number): string => (percent < 50 ? ANSI.green : percent < 80 ? ANSI.yellow : ANSI.red);

export const contextBar = (percent: number): string => {
  const filled = percent > 0 ? Math.max(1, Math.floor((percent * BAR_WIDTH) / 100)) : 0;
  return `${usageColor(percent)}${'█'.repeat(filled)}${ANSI.dim}${'⣿'.repeat(BAR_WIDTH - filled)}${ANSI.reset}`;
};

/** "Claude 3.5 Opus" and "Claude Opus" both read as "Opus". */
export const shortModelName = (name: string): string => name.replace(/Claude [0-9.]+ /, '').replace(/^Claude /, '');

export const formatDuration = (durationMs: number): string => {
  const total = Math.floor(durationMs / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
};

/** Time left until a rate-limit window resets: minutes under an hour, then the nearest hour, then the nearest day. */
export const formatCountdown = (remainingMs: number): string => {
  if (remainingMs < 3_600_000) {
    return `${Math.max(0, Math.floor(remainingMs / 60_000))}m`;
  }
  const hours = Math.round(remainingMs / 3_600_000);
  return hours < 24 ? `${hours}h` : `${Math.round(remainingMs / 86_400_000)}d`;
};

const percentOrNull = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : null;

/**
 * The host's own percentage when it has one; before the first response and after a compact it
 * is null, so the input tokens over the window size stand in (an empty bar at 0%, not no bar).
 */
const contextPercent = (window: StatusLinePayload['context_window']): number | null => {
  const reported = percentOrNull(window?.used_percentage);
  if (reported !== null) return reported;
  const size = window?.context_window_size ?? 0;
  if (size <= 0) return null;
  const usage = window?.current_usage;
  const input =
    (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);
  return Math.floor((input * 100) / size);
};

const localClock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** Nothing while the heartbeat is live or off; a word when it stopped, or runs with no runner while work waits for one. */
export const heartbeatSegment = (view: StatusLineHeartbeat | null, now: number): string => {
  const health = healthOf(view, new Date(now));
  if (view && health === HEALTH.stopped) {
    return paint(`💔 heartbeat stopped ${localClock(view.tickedAt)}`, ANSI.red);
  }
  if (view && health === HEALTH.noRunner && view.waiting.length > 0) {
    return paint(`⏸ no runner · ${view.waiting.length} waiting`, ANSI.yellow);
  }
  return '';
};

const folderLink = (dir: string): string =>
  `\x1b]8;;${pathToFileURL(dir).href}\x1b\\${basename(dir) || dir}\x1b]8;;\x1b\\`;

export const renderStatusLine = (payload: StatusLinePayload, options: StatusLineOptions = {}): string => {
  const dir = payload.workspace?.current_dir ?? payload.cwd ?? 'unknown';
  const model = shortModelName(payload.model?.display_name ?? 'Unknown');
  const cost = Math.floor((payload.cost?.total_cost_usd ?? payload.cost?.total_usd ?? 0) * 100) / 100;
  const durationMs = payload.cost?.total_duration_ms ?? 0;
  const context = contextPercent(payload.context_window);
  const palette = PALETTES[options.theme ?? 'dark'];
  const now = options.now ?? Date.now();
  const heartbeat = heartbeatSegment(options.heartbeat ?? null, now);

  const effort = payload.effort?.level ? ` ${paint(payload.effort.level, ANSI.dim)}` : '';

  const first = [
    `${options.emoji ?? '🤖'} ${paint(model, palette.text)}${effort}`,
    paint(`📁 ${folderLink(dir)}`, palette.folder),
    ...(options.branch ? [paint(`🌿 ${options.branch}`, palette.branch)] : []),
    ...(heartbeat ? [heartbeat] : [])
  ];

  const usage = context === null ? [] : [`${contextBar(context)} ${paint(`${context}%`, palette.text)}`];
  const hourly =
    durationMs > 0 ? ` ${paint(`($${((cost / (durationMs / 1000)) * 3600).toFixed(2)}/hr)`, ANSI.dim)}` : '';
  const limit = (label: string, window: RateLimitWindow | undefined): string[] => {
    const used = percentOrNull(window?.used_percentage);
    if (used === null) {
      return [];
    }
    const resetsAt = window?.resets_at;
    const text =
      typeof resetsAt === 'number' ? `${used}% ↻ ${formatCountdown(resetsAt * 1000 - now)}` : `${label} ${used}%`;
    return [paint(text, usageColor(used))];
  };
  const quota = Object.entries(payload.quota ?? {}).flatMap(([id, bucket]) => {
    if (bucket.disabled || typeof bucket.remaining_fraction !== 'number') {
      return [];
    }
    const resetsAt = Date.parse(bucket.reset_time ?? '') / 1000;
    return limit(id, {
      used_percentage: Math.round((1 - bucket.remaining_fraction) * 100),
      resets_at: Number.isFinite(resetsAt) ? resetsAt : undefined
    });
  });
  const limits = [
    ...limit('5h', payload.rate_limits?.five_hour),
    ...limit('7d', payload.rate_limits?.seven_day),
    ...quota
  ];
  const second = [
    ...usage,
    ...(options.oneRow && cost === 0 ? [] : [`${paint(`$${cost.toFixed(2)}`, ANSI.yellow)}${hourly}`]),
    ...(durationMs > 0 ? [paint(`⏱ ${formatDuration(durationMs)}`, ANSI.cyan)] : []),
    ...(limits.length > 0 ? [`⏳ ${limits.join(' · ')}`] : [])
  ];

  return options.oneRow
    ? [...first, ...second].join(` ${SEP} `)
    : `${first.join(` ${SEP} `)}\n\n${second.join(` ${SEP} `)}`;
};
