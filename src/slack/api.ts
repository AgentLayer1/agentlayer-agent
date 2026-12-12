/**
 * One Slack Web API request with a given token: read-only methods only, retried on a 429 after its Retry-After.
 */
import { fetchSignal } from '@/shared/call-signal';
import { log as baseLog } from '@/shared/log';

const log = baseLog.slack.with('api');
const SLACK_API_BASE = 'https://slack.com/api';

export interface ApiResponse {
  ok: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
}

/** A Slack Web API answer of `ok: false`, carrying Slack's own error code (`channel_not_found`, `invalid_auth`, …). */
export class SlackApiError extends Error {
  constructor(
    readonly method: string,
    readonly code: string
  ) {
    super(`Slack API ${method} failed: ${code}`);
  }
}

export interface AuthTestResponse extends ApiResponse {
  user: string;
  user_id: string;
  team: string;
  team_id: string;
  url: string;
}

export const request = async <T extends ApiResponse>(
  token: string,
  method: string,
  params: Record<string, string | number> = {}
): Promise<T> => {
  const url = new URL(`${SLACK_API_BASE}/${method}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: fetchSignal()
    });

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after') ?? '1');
      log.warn(`${method} rate-limited; sleeping ${retryAfter}s`);
      await new Promise((resolveSleep) => setTimeout(resolveSleep, retryAfter * 1000));
      continue;
    }

    const data = (await res.json()) as T;
    if (!data.ok) {
      throw new SlackApiError(method, data.error ?? `HTTP ${res.status}`);
    }
    return data;
  }
  throw new Error(`Slack API ${method} failed: exhausted retries (rate limit)`);
};
