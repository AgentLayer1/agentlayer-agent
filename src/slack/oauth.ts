/**
 * Slack OAuth v2 with PKCE — public client, no client_secret — one sign-in per workspace.
 *
 * Confirmed GA 2026-03-30: https://docs.slack.dev/changelog/2026/03/30/pkce/
 *
 * Flow: code_verifier (random 64B b64url) → code_challenge (SHA-256, b64url) →
 * browser to /oauth/v2/authorize → localhost callback → POST /oauth.v2.access
 * with code + code_verifier (no client_secret) → access + refresh tokens.
 *
 * Refresh tokens rotate on every refresh and expire after 30d of inactivity.
 */
import { agentDisplayName } from '@/shared/agent-name';
import { fetchSignal } from '@/shared/call-signal';
import { log as baseLog } from '@/shared/log';
import { CLI_COMMAND, pluginName } from '@/shared/naming';
import { request, type AuthTestResponse } from './api';
import {
  defaultClientId,
  REFRESH_THRESHOLD_SECONDS,
  SLACK_OAUTH_AUTHORIZE_URL,
  SLACK_OAUTH_TOKEN_URL,
  SLACK_USER_SCOPES
} from './config';
import { readRecord, saveRecord } from './store';
import type { SlackOAuthResponse, SlackRecord } from './types';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const log = baseLog.slack.with('oauth');

/** The sign-in command, naming the workspace when it is a re-sign-in to a known one. */
export const authCommand = (team?: string): string => `${CLI_COMMAND} slack auth${team ? ` --team=${team}` : ''}`;

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generatePkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(64));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function openInBrowser(url: string): void {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    spawn(opener, [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    // operator can paste from terminal
  }
}

/**
 * Defense-in-depth: refuse any token whose scopes include write or DM
 * capabilities. Slack only grants what we request in the OAuth URL (so this
 * shouldn't fire), but if it ever does (workspace policy override, future code
 * change adds a scope by accident, malicious tampering), we fail loud at the
 * moment the token is minted rather than discovering it mid-operation.
 */
function assertReadOnlyScopes(scopeString: string): void {
  const scopes = scopeString
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const violations = scopes.filter((s) =>
    /(:write|^chat:write|^im:|^mpim:|^commands$|^incoming-webhook$|^files:write|^pins:write|^reactions:write|^usergroups:write|^bookmarks:write)/i.test(
      s
    )
  );
  if (violations.length > 0) {
    throw new Error(
      `Refusing token with non-read scopes: ${violations.join(', ')}. ` +
        `The ${CLI_COMMAND} slack CLI is read-only by design. Re-create the Slack app at https://api.slack.com/apps ` +
        `with ONLY user-token scopes from the read-only set (channels:history, channels:read, groups:history, ` +
        `groups:read, users:read, search:read) and re-run \`${authCommand()}\`.`
    );
  }
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const isFresh = (record: SlackRecord): boolean => record.expires_at - nowSeconds() > REFRESH_THRESHOLD_SECONDS;

const postToken = async (body: Record<string, string>): Promise<SlackOAuthResponse> => {
  const res = await fetch(SLACK_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: fetchSignal(),
    body: new URLSearchParams(body)
  });
  return (await res.json()) as SlackOAuthResponse;
};

/**
 * Rotates one workspace's tokens. The write is a compare-and-swap on the refresh token this rotation spent, so when
 * another process rotated first (or a new sign-in landed), its record is the one kept and returned.
 */
const refresh = async (record: SlackRecord): Promise<SlackRecord> => {
  log.info(`refreshing the access token for ${record.team_id}`);
  const data = await postToken({
    client_id: record.client_id,
    grant_type: 'refresh_token',
    refresh_token: record.refresh_token
  });
  // A refresh returns the tokens at the top level; authed_user carries only {id}, unless Slack ever nests them.
  const access_token = data.access_token ?? data.authed_user?.access_token;
  if (!data.ok || !access_token) {
    const current = readRecord(record.team_id);
    if (current && current.refresh_token !== record.refresh_token && isFresh(current)) {
      return current;
    }
    throw new Error(
      `Slack token refresh for ${record.team_id} failed: ${data.error ?? 'unknown'}. ` +
        `Refresh tokens expire after 30 days unused; sign in again with \`${authCommand(record.team_id)}\`.`
    );
  }
  const scope = data.scope ?? data.authed_user?.scope ?? record.scope;
  assertReadOnlyScopes(scope);
  return saveRecord(
    {
      ...record,
      access_token,
      refresh_token: data.refresh_token ?? data.authed_user?.refresh_token ?? record.refresh_token,
      expires_at: nowSeconds() + (data.expires_in ?? data.authed_user?.expires_in ?? 43200),
      scope
    },
    record.refresh_token
  );
};

// Parallel reads of one workspace that meet an expired token share one refresh: a second refresh with the same
// rotating token would spend it twice.
const refreshing = new Map<string, Promise<SlackRecord>>();

/** A valid access token for one workspace, refreshed first when it is about to expire. */
export const accessToken = async (team: string): Promise<string> => {
  const record = readRecord(team);
  if (!record) {
    throw new Error(`Not signed in to Slack workspace ${team}. Sign in with \`${authCommand()}\`.`);
  }
  if (isFresh(record)) {
    return record.access_token;
  }
  const pending =
    refreshing.get(team) ??
    refresh(record).finally(() => {
      refreshing.delete(team);
    });
  refreshing.set(team, pending);
  return (await pending).access_token;
};

/**
 * Signs in to one workspace, whichever the operator picks on Slack's page, and saves its record. The app is
 * `clientId`, else the one `team`'s record was minted by (a re-sign-in), else the default `AGENT_SLACK_CLIENT_ID`.
 */
export async function runAuthFlow(
  options: { clientId?: string; team?: string } = {}
): Promise<{ record: SlackRecord; identity: AuthTestResponse }> {
  const clientId =
    options.clientId ?? (options.team ? readRecord(options.team)?.client_id : undefined) ?? defaultClientId();
  if (!clientId) {
    throw new Error(
      'No Slack app to sign in with: AGENT_SLACK_CLIENT_ID is not set in the env and no --client-id was given. ' +
        `Run \`/${pluginName()}:configure-skills\` → Slack, which walks you through creating the Slack app and plants its Client ID ` +
        'in <HOME>/.claude/settings.local.json under env.'
    );
  }

  const { verifier, challenge } = generatePkce();
  const stateParam = b64url(randomBytes(32));

  const server = createServer();
  await new Promise<void>((resolveFn, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveFn);
  });
  const { port } = server.address() as AddressInfo;
  const redirect_uri = `http://localhost:${port}/callback`;

  const authUrl = new URL(SLACK_OAUTH_AUTHORIZE_URL);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('user_scope', SLACK_USER_SCOPES.join(','));
  authUrl.searchParams.set('redirect_uri', redirect_uri);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', stateParam);

  log.info('opening browser for Slack OAuth');
  log.info(`if it doesn't open, visit: ${authUrl.toString()}`);
  openInBrowser(authUrl.toString());

  const code = await new Promise<string>((resolveFn, reject) => {
    const timeout = setTimeout(
      () => {
        server.close();
        reject(new Error(`OAuth timed out after 5 minutes — re-run \`${authCommand()}\` and complete the browser flow.`));
      },
      5 * 60 * 1000
    );

    server.on('request', (req, res) => {
      const reqUrl = new URL(req.url ?? '/', redirect_uri);
      const code = reqUrl.searchParams.get('code');
      const err = reqUrl.searchParams.get('error');
      const returnedState = reqUrl.searchParams.get('state');
      const settle = (
        status: number,
        body: string,
        outcome: { ok: true; code: string } | { ok: false; err: Error }
      ) => {
        clearTimeout(timeout);
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(body);
        server.close();
        if (outcome.ok) resolveFn(outcome.code);
        else reject(outcome.err);
      };
      if (err)
        return settle(400, `Slack OAuth failed: ${err}. You can close this tab.`, {
          ok: false,
          err: new Error(`OAuth denied: ${err}`)
        });
      if (!code)
        return settle(400, 'Slack OAuth failed: missing ?code= parameter. You can close this tab.', {
          ok: false,
          err: new Error('OAuth callback missing code')
        });
      if (returnedState !== stateParam)
        return settle(400, 'Slack OAuth failed: state mismatch (CSRF guard). You can close this tab.', {
          ok: false,
          err: new Error('OAuth state mismatch')
        });
      settle(200, `${agentDisplayName()} authenticated to Slack. You can close this tab.`, { ok: true, code });
    });
  });

  const data = await postToken({ client_id: clientId, code, code_verifier: verifier, redirect_uri });
  const minted = data.authed_user;
  if (!data.ok || !minted?.access_token || !minted.refresh_token || !minted.scope) {
    throw new Error(`Slack token exchange failed: ${data.error ?? JSON.stringify(data)}`);
  }
  assertReadOnlyScopes(minted.scope);
  // The exchange names no workspace URL, and the record is filed under the team the token itself answers for.
  const identity = await request<AuthTestResponse>(minted.access_token, 'auth.test');
  const record = saveRecord({
    team_id: identity.team_id,
    user_id: identity.user_id,
    client_id: clientId,
    access_token: minted.access_token,
    refresh_token: minted.refresh_token,
    expires_at: nowSeconds() + (minted.expires_in ?? 43200),
    scope: minted.scope,
    authed_at: new Date().toISOString()
  });
  return { record, identity };
}
