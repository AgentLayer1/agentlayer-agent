/**
 * The 1.4.0 Slack step: a home's one Slack sign-in (`secrets/slack/slack-tokens.json`) becomes the first of many,
 * `secrets/slack/<team id>.json`, and its channel map (`concepts/slack-channels.md`) is stamped with that workspace's
 * `slack_team`, which is how a map is found now; the file keeps its name and its links.
 *
 * Nothing reads the old file after this, so it never survives the step: one that can't be moved is deleted and the
 * report carries the command to sign in again. No network: a moved sign-in Slack no longer accepts shows as such in
 * `slack_whoami`. Idempotent: with no old file, an unstamped map is stamped when exactly one workspace is signed in.
 */
import { FOLDERS } from '../../../src/config';
import { teamOf, withTeam } from '../../../src/slack/channel-map';
import { defaultClientId, slackSecretsDir } from '../../../src/slack/config';
import { authCommand } from '../../../src/slack/oauth';
import { parseRecord, readStore, saveRecord } from '../../../src/slack/store';
import { isRecord } from '../../../src/shared/json-block';
import { readTextIfExists } from '../../../src/shared/text';
import { readJsonData } from '../../../src/shared/update-json';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface SlackMigration {
  /** none: no old sign-in; moved: now `<team>.json`; removed: it couldn't be moved, so `signIn` again. */
  tokens: 'none' | 'moved' | 'removed';
  team?: string;
  error?: string;
  signIn?: string;
  /** none: no unstamped map; stamped: it names `team` now; left: its workspace isn't known, so the slack skill asks. */
  map: 'none' | 'stamped' | 'left';
}

const legacyFile = (): string => resolve(slackSecretsDir(), 'slack-tokens.json');

const readLegacy = (): unknown => {
  try {
    return readJsonData(legacyFile());
  } catch {
    return undefined;
  }
};

const moveTokens = (): Pick<SlackMigration, 'tokens' | 'team' | 'error' | 'signIn'> => {
  const old = readLegacy();
  const clientId = defaultClientId();
  const record = isRecord(old)
    ? parseRecord({ authed_at: new Date().toISOString(), ...old, client_id: clientId })
    : undefined;
  if (!record) {
    return {
      tokens: 'removed',
      error: clientId
        ? "the old Slack sign-in was unreadable or didn't name its workspace"
        : 'AGENT_SLACK_CLIENT_ID is not set, so the sign-in could never be refreshed',
      signIn: authCommand()
    };
  }
  return { tokens: 'moved', team: saveRecord(record).team_id };
};

const stampMap = (team: string | undefined): SlackMigration['map'] => {
  const map = resolve(FOLDERS.CONCEPTS, 'slack-channels.md');
  const text = readTextIfExists(map);
  if (!text || teamOf(text)) {
    return 'none';
  }
  if (!team) {
    return 'left';
  }
  writeFileSync(map, withTeam(text, team));
  return 'stamped';
};

export const migrateSlackWorkspaces = (): SlackMigration => {
  const tokens = existsSync(legacyFile()) ? moveTokens() : { tokens: 'none' as const };
  rmSync(legacyFile(), { force: true });
  const { records } = readStore();
  const only = records.length === 1 ? records[0]?.team_id : undefined;
  return { ...tokens, map: stampMap(tokens.tokens === 'moved' ? tokens.team : only) };
};
