/**
 * The 1.4.0 Slack step: a home's one Slack sign-in (`secrets/slack/slack-tokens.json`) becomes the first of many,
 * `secrets/slack/<team id>.json`, and its channel map (`concepts/slack-channels.md`) becomes that workspace's,
 * `slack-channels-<workspace>.md` with `slack_team` in its frontmatter, its wikilinks rewritten outside `raw/`.
 *
 * Nothing reads the old file after this, so it never survives the step: a sign-in that can't be moved is deleted and
 * the report carries the command to sign in again. A moved one Slack doesn't accept stays, and the report says so.
 * Idempotent: with no old file, only a map still unstamped while exactly one workspace is signed in is finished.
 */
import { FOLDERS } from '../../../src/config';
import { request, type AuthTestResponse } from '../../../src/slack/api';
import { authTest } from '../../../src/slack/client';
import { defaultClientId, SLACK_USER_SCOPES, slackSecretsDir } from '../../../src/slack/config';
import { teamOf } from '../../../src/slack/channel-map';
import { authCommand } from '../../../src/slack/oauth';
import { readStore, saveRecord } from '../../../src/slack/store';
import { isRecord } from '../../../src/shared/json-block';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export interface SlackMigration {
  /** none: no old sign-in; moved: now `<team id>.json`; removed: it couldn't be moved, so sign in again. */
  tokens: 'none' | 'moved' | 'removed';
  workspace?: string;
  /** False when Slack didn't accept the moved sign-in; `error` says why and `signIn` how to replace it. */
  verified?: boolean;
  error?: string;
  signIn?: string;
  /** none: no unstamped map; stamped: renamed and stamped; left: its workspace isn't known; clash: the new name is taken. */
  map: 'none' | 'stamped' | 'left' | 'clash';
  mapFile?: string;
  linksRewritten: string[];
}

const OLD_MAP = 'slack-channels';
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const domainOf = (url: string): string => new URL(url).hostname.split('.')[0] ?? url;
const legacyFile = (): string => resolve(slackSecretsDir(), 'slack-tokens.json');

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The old sign-in moved to its team's file, or the reason it couldn't be. */
const moveTokens = async (): Promise<{ result: Partial<SlackMigration>; identity?: AuthTestResponse }> => {
  const old: unknown = (() => {
    try {
      return JSON.parse(readFileSync(legacyFile(), 'utf-8'));
    } catch {
      return undefined;
    }
  })();
  const removed = (error: string): { result: Partial<SlackMigration> } => ({
    result: { tokens: 'removed', error, signIn: authCommand() }
  });
  const access = isRecord(old) ? text(old.access_token) : undefined;
  const refresh = isRecord(old) ? text(old.refresh_token) : undefined;
  if (!isRecord(old) || !access || !refresh || typeof old.expires_at !== 'number') {
    return removed('the old Slack sign-in file was unreadable');
  }
  const clientId = defaultClientId();
  if (!clientId) {
    return removed('AGENT_SLACK_CLIENT_ID is not set, so the sign-in could never be refreshed');
  }
  const asked =
    text(old.team_id) && text(old.user_id)
      ? undefined
      : await request<AuthTestResponse>(access, 'auth.test').catch(() => undefined);
  const team = text(old.team_id) ?? asked?.team_id;
  const user = text(old.user_id) ?? asked?.user_id;
  if (!team || !user) {
    return removed("the old sign-in doesn't name its workspace, and Slack didn't say which");
  }
  saveRecord({
    team_id: team,
    user_id: user,
    client_id: clientId,
    access_token: access,
    refresh_token: refresh,
    expires_at: old.expires_at,
    scope: text(old.scope) ?? SLACK_USER_SCOPES.join(','),
    authed_at: text(old.authed_at) ?? new Date().toISOString()
  });
  try {
    const identity = await authTest(team);
    return { result: { tokens: 'moved', workspace: domainOf(identity.url), verified: true }, identity };
  } catch (error) {
    return {
      result: { tokens: 'moved', workspace: team, verified: false, error: messageOf(error), signIn: authCommand(team) }
    };
  }
};

const withTeam = (markdown: string, team: string): string => {
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(markdown);
  return front
    ? markdown.replace(front[0], `---\n${front[1]}\nslack_team: ${team}\n---\n`)
    : `---\nslack_team: ${team}\n---\n\n${markdown}`;
};

const markdownUnder = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .filter((rel) => rel.endsWith('.md') && !rel.split(sep).includes('raw'))
        .map((rel) => join(dir, rel))
        .filter((path) => statSync(path).isFile())
    : [];

/** Points `[[concepts/slack-channels]]` (with or without an alias or heading) at the renamed map. */
const rewriteLinks = (slug: string): string[] => {
  const link = /\[\[concepts\/slack-channels(?=[\]|#])/g;
  return markdownUnder(FOLDERS.KNOWLEDGE).flatMap((path) => {
    const before = readFileSync(path, 'utf-8');
    const after = before.replace(link, `[[concepts/${slug}`);
    if (after === before) {
      return [];
    }
    writeFileSync(path, after);
    return [relative(FOLDERS.KNOWLEDGE, path)];
  });
};

/** The old map becomes `identity`'s: stamped and renamed, its links following it. */
const moveMap = (identity: AuthTestResponse | undefined): Pick<SlackMigration, 'map' | 'mapFile' | 'linksRewritten'> => {
  const oldMap = resolve(FOLDERS.CONCEPTS, `${OLD_MAP}.md`);
  if (!existsSync(oldMap) || teamOf(readFileSync(oldMap, 'utf-8'))) {
    return { map: 'none', linksRewritten: [] };
  }
  if (!identity) {
    return { map: 'left', mapFile: `concepts/${OLD_MAP}.md`, linksRewritten: [] };
  }
  const slug = `${OLD_MAP}-${domainOf(identity.url)}`;
  const target = resolve(FOLDERS.CONCEPTS, `${slug}.md`);
  if (existsSync(target)) {
    return { map: 'clash', mapFile: `concepts/${slug}.md`, linksRewritten: [] };
  }
  writeFileSync(oldMap, withTeam(readFileSync(oldMap, 'utf-8'), identity.team_id));
  renameSync(oldMap, target);
  return { map: 'stamped', mapFile: `concepts/${slug}.md`, linksRewritten: rewriteLinks(slug) };
};

/** The workspace an unstamped map can only belong to: the one sign-in, when there is exactly one and it answers. */
const onlyWorkspace = async (): Promise<AuthTestResponse | undefined> => {
  const { records } = readStore();
  const [only] = records;
  return only && records.length === 1 ? authTest(only.team_id).catch(() => undefined) : undefined;
};

export const migrateSlackWorkspaces = async (): Promise<SlackMigration> => {
  if (!existsSync(legacyFile())) {
    return { tokens: 'none', ...moveMap(await onlyWorkspace()) };
  }
  const { result, identity } = await moveTokens();
  rmSync(legacyFile(), { force: true });
  return { tokens: 'none', ...result, ...moveMap(identity) };
};
