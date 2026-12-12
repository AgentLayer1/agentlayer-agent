import { describe, expect, test } from 'bun:test';
import {
  contextBar,
  formatCountdown,
  formatDuration,
  heartbeatSegment,
  renderStatusLine,
  shortModelName,
  type StatusLinePayload
} from './render';

const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, '');
const payload: StatusLinePayload = {
  model: { display_name: 'Claude 3.5 Opus' },
  workspace: { current_dir: '/Users/ada/Agents/Scout', project_dir: '/Users/ada/Agents/Scout' },
  cost: { total_cost_usd: 1.009, total_duration_ms: 30 * 60 * 1000 },
  context_window: { used_percentage: 25.7 }
};

describe('renderStatusLine', () => {
  test('line one carries the short model, the folder as a file link, and the branch when given', () => {
    const [first, blank, second] = renderStatusLine(payload, { branch: 'main' }).split('\n');
    expect(plain(first)).toBe('🤖 Opus │ 📁 Scout │ 🌿 main');
    expect(first).toContain('\x1b]8;;file:///Users/ada/Agents/Scout\x1b\\Scout\x1b]8;;\x1b\\');
    expect(renderStatusLine({ cwd: '/Users/ada/My Agents/Scout' })).toContain('file:///Users/ada/My%20Agents/Scout');
    expect(blank).toBe('');
    expect(plain(second)).toBe('███⣿⣿⣿⣿⣿⣿⣿⣿⣿ 25% │ $1.00 ($2.00/hr) │ ⏱ 30m 0s');
  });

  test('the effort level follows the model when the host reports one', () => {
    const first = renderStatusLine({ ...payload, effort: { level: 'high' } }).split('\n')[0];
    expect(plain(first)).toBe('🤖 Opus high │ 📁 Scout');
  });

  test('no branch, no branch segment; the agent emoji replaces the robot', () => {
    const first = renderStatusLine(payload, { emoji: '🍌' }).split('\n')[0];
    expect(plain(first)).toBe('🍌 Opus │ 📁 Scout');
  });

  test('a null percentage falls back to the input tokens over the window size, an empty bar at session start', () => {
    const fresh = renderStatusLine({
      ...payload,
      cost: { total_cost_usd: 0, total_duration_ms: 0 },
      context_window: { used_percentage: null, context_window_size: 200_000, current_usage: null }
    }).split('\n')[2];
    expect(plain(fresh)).toBe('⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿ 0% │ $0.00');
    const afterCompact = renderStatusLine({
      ...payload,
      context_window: {
        used_percentage: null,
        context_window_size: 200_000,
        current_usage: { input_tokens: 10_000, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 30_000 }
      }
    }).split('\n')[2];
    expect(plain(afterCompact)).toStartWith('███⣿⣿⣿⣿⣿⣿⣿⣿⣿ 30% │');
  });

  test('no percentage and no window size drops the bar; zero duration drops the rate and the clock', () => {
    const second = renderStatusLine({
      ...payload,
      cost: { total_cost_usd: 0, total_duration_ms: 0 },
      context_window: { used_percentage: null }
    }).split('\n')[2];
    expect(plain(second)).toBe('$0.00');
  });

  test('rate-limit windows render when the host reports them, each on the usage colour scale', () => {
    const second = renderStatusLine({
      ...payload,
      rate_limits: { five_hour: { used_percentage: 23.5 }, seven_day: { used_percentage: 91 } }
    }).split('\n')[2];
    expect(plain(second)).toEndWith('│ ⏳ 5h 23% · 7d 91%');
    expect(second).toContain('\x1b[32m5h 23%');
    expect(second).toContain('\x1b[31m7d 91%');
    expect(
      plain(renderStatusLine({ ...payload, rate_limits: { seven_day: { used_percentage: 5 } } }).split('\n')[2])
    ).toEndWith('│ ⏳ 7d 5%');
  });

  test('a window with a reset time shows the countdown to it in place of the window label', () => {
    const now = Date.UTC(2026, 0, 1);
    const inSeconds = (ms: number): number => (now + ms) / 1000;
    const second = renderStatusLine(
      {
        ...payload,
        rate_limits: {
          five_hour: { used_percentage: 16, resets_at: inSeconds((2 * 60 + 13) * 60_000) },
          seven_day: { used_percentage: 56, resets_at: inSeconds((3 * 24 + 4) * 3_600_000) }
        }
      },
      { now }
    ).split('\n')[2];
    expect(plain(second)).toEndWith('│ ⏳ 16% ↻ 2h · 56% ↻ 3d');
    expect(second).toContain('\x1b[33m56% ↻ 3d');
  });

  test("Antigravity's payload: its cost, the effort once, and each quota bucket with a fraction", () => {
    const now = Date.parse('2026-07-06T07:50:32Z') - 3 * 60 * 60 * 1000;
    const antigravity: StatusLinePayload = {
      model: { display_name: 'Gemini 4 Argon (Medium)' },
      workspace: { current_dir: '/Users/ada/Agents/Scout', project_dir: '/Users/ada/Agents/Scout' },
      cost: { total_usd: 0.4213 },
      context_window: { used_percentage: 14.24 },
      quota: {
        'gemini-weekly': { remaining_fraction: 0.9378, reset_time: '2026-07-06T07:50:32Z' },
        'gemini-daily': { remaining_fraction: 0.5, reset_time: 'soon' },
        credits: {},
        'gemini-off': { remaining_fraction: 0.1, disabled: true }
      }
    };
    const [first, , second] = renderStatusLine(antigravity, { now }).split('\n').map(plain);
    expect(first).toContain('Gemini 4 Argon (Medium) │');
    expect(first.toLowerCase().split('medium')).toHaveLength(2);
    expect(second).toContain('$0.42');
    expect(second).toContain('⏳ 6% ↻ 3h · gemini-daily 50%');
    expect(second).not.toContain('gemini-off');
  });

  test('dark is the default palette; light swaps white and the bright hues for ones a light background shows', () => {
    const dark = renderStatusLine(payload, { branch: 'main' });
    expect(renderStatusLine(payload, { branch: 'main', theme: 'dark' })).toBe(dark);
    expect(dark).toContain('\x1b[37mOpus');
    expect(dark).toContain('\x1b[94m📁');
    expect(dark).toContain('\x1b[96m🌿 main');
    const light = renderStatusLine(payload, { branch: 'main', theme: 'light' });
    expect(light).toContain('\x1b[39mOpus');
    expect(light).toContain('\x1b[34m📁');
    expect(light).toContain('\x1b[36m🌿 main');
    expect(light).toContain('\x1b[39m25%');
    expect(plain(light)).toBe(plain(dark));
  });

  test('an empty payload still renders without throwing', () => {
    expect(plain(renderStatusLine({}))).toBe('🤖 Unknown │ 📁 unknown\n\n$0.00');
  });
});

describe('heartbeatSegment', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const view = (tickedAt: string, beatAt: string | null, waiting: string[] = []) => ({
    tickedAt,
    runner: beatAt ? { beatAt, live: true } : null,
    waiting
  });

  test('says nothing while live or off, the stop time once stopped, and a runnerless wait only when something waits', () => {
    expect(heartbeatSegment(view('2026-12-11T11:59:00Z', '2026-12-11T11:59:30Z', ['brain']), now), 'live').toBe('');
    expect(heartbeatSegment(null, now), 'off').toBe('');
    expect(plain(heartbeatSegment(view('2026-12-11T11:52:00Z', '2026-12-11T11:52:00Z'), now))).toBe('💔 heartbeat stopped 11:52');
    expect(plain(heartbeatSegment(view('2026-12-11T11:59:00Z', null, ['brain', 'pr-reviews']), now))).toBe('⏸ no runner · 2 waiting');
    expect(heartbeatSegment(view('2026-12-11T11:59:00Z', null), now), 'no runner, nothing waiting').toBe('');
  });

  test('ends line one when it has something to say', () => {
    const stopped = renderStatusLine(payload, { branch: 'main', now, heartbeat: view('2026-12-11T11:52:00Z', null) });
    expect(plain(stopped).split('\n')[0]).toEndWith('🌿 main │ 💔 heartbeat stopped 11:52');
    expect(plain(renderStatusLine(payload, { branch: 'main', now })).split('\n')[0]).toEndWith('🌿 main');
  });
});

describe('contextBar', () => {
  test('fills twelve cells by percentage and colours by threshold', () => {
    expect(plain(contextBar(0))).toBe('⣿'.repeat(12));
    expect(plain(contextBar(100))).toBe('█'.repeat(12));
    expect(contextBar(49)).toStartWith('\x1b[32m');
    expect(contextBar(50)).toStartWith('\x1b[33m');
    expect(contextBar(80)).toStartWith('\x1b[31m');
  });

  test('shows one cell for any usage too small to fill a whole cell', () => {
    expect(plain(contextBar(1))).toBe(`█${'⣿'.repeat(11)}`);
  });
});

describe('formatCountdown', () => {
  test('minutes under an hour, then the nearest hour, then the nearest day; a passed reset reads 0m', () => {
    expect(formatCountdown((6 * 24 + 23) * 3_600_000)).toBe('7d');
    expect(formatCountdown((3 * 24 + 11) * 3_600_000)).toBe('3d');
    expect(formatCountdown((3 * 24 + 13) * 3_600_000)).toBe('4d');
    expect(formatCountdown(23 * 3_600_000 + 40 * 60_000)).toBe('1d');
    expect(formatCountdown(23 * 3_600_000 + 20 * 60_000)).toBe('23h');
    expect(formatCountdown(4 * 3_600_000 + 29 * 60_000)).toBe('4h');
    expect(formatCountdown(4 * 3_600_000 + 31 * 60_000)).toBe('5h');
    expect(formatCountdown(3_600_000)).toBe('1h');
    expect(formatCountdown(59 * 60_000 + 59_000)).toBe('59m');
    expect(formatCountdown(-5_000)).toBe('0m');
  });
});

describe('shortModelName / formatDuration', () => {
  test('strips the Claude prefix with or without a version', () => {
    expect(shortModelName('Claude 3.5 Opus')).toBe('Opus');
    expect(shortModelName('Claude Opus')).toBe('Opus');
    expect(shortModelName('Fable')).toBe('Fable');
  });

  test('picks the two largest units', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(3_725_000)).toBe('1h 2m');
  });
});
