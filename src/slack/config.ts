/**
 * Slack integration config — paths, scopes, client_id.
 *
 * No company-specific data lives here. Each workspace's Slack app has a public client_id; the default one is planted
 * into the `<HOME>/.claude/settings.local.json` env block by the configure-skills Slack walk, and each sign-in keeps
 * the one that minted it.
 *
 * Channel categorisation lives in one map per workspace, `<HOME>/knowledge/concepts/slack-channels-<domain>.md`,
 * keyed by its `slack_team` frontmatter: operator-curated markdown, read by the `slack` skill and by `channel-map.ts`,
 * never written by this code. The CLI exposes primitives only.
 */
import { FOLDERS } from '@/config';
import { env } from '@/shared/env';
import { resolve } from 'node:path';

/**
 * The default Slack app's public OAuth client_id (`AGENT_SLACK_CLIENT_ID`), for a sign-in that names no app.
 * Empty until the configure-skills Slack walk plants it.
 */
export const defaultClientId = (): string => env('AGENT_SLACK_CLIENT_ID') ?? '';

export const SLACK_OAUTH_AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize';
export const SLACK_OAUTH_TOKEN_URL = 'https://slack.com/api/oauth.v2.access';

/**
 * User-token scopes. No bot scopes (we only ever use user-token flow).
 * No DM scopes (`im:*`, `mpim:*`). No write scopes (`chat:write*`).
 */
export const SLACK_USER_SCOPES = [
  'channels:history',
  'channels:read',
  'groups:history',
  'groups:read',
  'users:read',
  'search:read'
] as const;

/** Slack sign-ins, one `<team_id>.json` per workspace, under the deny-gated secrets dir (0700): off Claude's Read
 *  tool and the Bash sandbox. Managed by the CLI's `slack auth`. */
export const slackSecretsDir = (): string => resolve(FOLDERS.SECRETS, 'slack');
export const slackRecordFile = (team: string): string => resolve(slackSecretsDir(), `${team}.json`);

/** How many seconds before access-token expiry to proactively refresh. */
export const REFRESH_THRESHOLD_SECONDS = 60;
