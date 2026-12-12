/**
 * A stand-in Slack for tests: `fetch` answers from in-memory workspaces, each reached by its own access token, and
 * sign-ins are seeded straight into the test home's store.
 */
import type { SearchMatch } from './client';
import { saveRecord } from './store';
import type { SlackChannel, SlackMessage, SlackOAuthResponse, SlackRecord, SlackUser } from './types';

export interface FakeWorkspace {
  team: string;
  domain: string;
  name: string;
  user: string;
  channels: SlackChannel[];
  history?: Record<string, SlackMessage[]>;
  replies?: Record<string, SlackMessage[]>;
  search?: SearchMatch[];
  users?: SlackUser[];
  /** Every method answers `invalid_auth`, as for a revoked sign-in. */
  revoked?: boolean;
  /** Methods that answer `fatal_error`, as for an outage. */
  failing?: string[];
}

export const channel = (id: string, name: string): SlackChannel => ({
  id,
  name,
  is_private: false,
  is_archived: false,
  is_member: true
});

export const tokenOf = (team: string): string => `xoxp-${team}`;

/** Seeds a sign-in for `team`, fresh for an hour unless `overrides` say otherwise. */
export const signIn = (team: string, overrides: Partial<SlackRecord> = {}): SlackRecord =>
  saveRecord({
    team_id: team,
    user_id: `U${team}`,
    client_id: 'A0APP',
    access_token: tokenOf(team),
    refresh_token: `xoxe-${team}`,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    scope: 'channels:history,channels:read',
    authed_at: '2026-12-01T00:00:00.000Z',
    ...overrides
  });

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });

/**
 * Replaces `fetch` until `restore`. `calls` records each API method as `<team> <method>`, and each token request as
 * `oauth <grant>`; `token` answers the token endpoint.
 */
export const fakeSlack = (
  workspaces: readonly FakeWorkspace[],
  token: (body: URLSearchParams) => SlackOAuthResponse | Promise<SlackOAuthResponse> = () => ({
    ok: false,
    error: 'invalid_grant'
  })
): { calls: string[]; restore: () => void } => {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = url.pathname.replace('/api/', '');
    if (method === 'oauth.v2.access') {
      const body = new URLSearchParams(String(init?.body ?? ''));
      calls.push(`oauth ${body.get('grant_type') ?? 'code'}`);
      return json(await token(body));
    }
    const bearer = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '');
    const workspace = workspaces.find((each) => tokenOf(each.team) === bearer);
    calls.push(`${workspace?.team ?? '?'} ${method}`);
    if (!workspace || workspace.revoked) {
      return json({ ok: false, error: 'invalid_auth' });
    }
    if (workspace.failing?.includes(method)) {
      return json({ ok: false, error: 'fatal_error' });
    }
    const param = (name: string): string => url.searchParams.get(name) ?? '';
    const found = workspace.channels.find((each) => each.id === param('channel'));
    switch (method) {
      case 'auth.test':
        return json({
          ok: true,
          user: workspace.user,
          user_id: `U${workspace.team}`,
          team: workspace.name,
          team_id: workspace.team,
          url: `https://${workspace.domain}.slack.com/`
        });
      case 'conversations.list':
        return json({ ok: true, channels: workspace.channels });
      case 'conversations.info':
        return json(found ? { ok: true, channel: found } : { ok: false, error: 'channel_not_found' });
      case 'conversations.history':
        return json({ ok: true, messages: workspace.history?.[param('channel')] ?? [], has_more: false });
      case 'conversations.replies':
        return json({ ok: true, messages: workspace.replies?.[`${param('channel')}:${param('ts')}`] ?? [] });
      case 'users.info': {
        const user = workspace.users?.find((each) => each.id === param('user'));
        return json(user ? { ok: true, user } : { ok: false, error: 'user_not_found' });
      }
      case 'search.messages':
        return json({ ok: true, messages: { matches: workspace.search ?? [], total: workspace.search?.length ?? 0 } });
      default:
        return json({ ok: false, error: `unknown_method ${method}` });
    }
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = real;
    }
  };
};
