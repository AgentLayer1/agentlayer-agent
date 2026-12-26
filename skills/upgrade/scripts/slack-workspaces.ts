/**
 * The 1.4.0 Slack step: a home's one Slack sign-in (`secrets/slack/slack-tokens.json`) becomes the first of many,
 * `secrets/slack/<team id>.json`, and its channel map (`concepts/slack-channels.md`) is stamped with that workspace's
 * `slack_team`, which is how a map is found now; the file keeps its name and its links.
 *
 * The team is the one the old file names, never a guess from other sign-ins. A sign-in made since (with this code) is
 * newer and is kept. Nothing reads the old file after this, so it never survives the step: one that can't be moved is
 * deleted and the report carries the command to sign in again, but only after the map is stamped, so a run stopped
 * midway redoes the same work. No network, and an error stays in the report instead of failing the upgrade.
 */
import { FOLDERS } from '../../../src/config';
import { rmSync } from '../../../src/shared/home-files';
import { teamOf, withTeam } from '../../../src/slack/channel-map';
import { defaultClientId, slackSecretsDir } from '../../../src/slack/config';
import { authCommand } from '../../../src/slack/oauth';
import { parseRecord, readRecord, saveRecord } from '../../../src/slack/store';
import { isRecord } from '../../../src/shared/json-block';
import { readTextIfExists } from '../../../src/shared/text';
import { readJsonData } from '../../../src/shared/update-json';
import { writeFileAtomic } from '../../../src/shared/utils';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface SlackMigration {
  /**
   * none: no old sign-in; moved: now `<team>.json`; kept: that team already had a newer sign-in, which stays;
   * removed: it couldn't be moved, so `signIn` again.
   */
  tokens: 'none' | 'moved' | 'kept' | 'removed';
  team?: string;
  error?: string;
  signIn?: string;
  /** none: no unstamped map; stamped: it names `team` now; left: the old file named no team, so the slack skill asks. */
  map: 'none' | 'stamped' | 'left';
}

const legacyFile = (): string => resolve(slackSecretsDir(), 'slack-tokens.json');

const readLegacy = (): Record<string, unknown> | undefined => {
  try {
    const data = readJsonData(legacyFile());
    return isRecord(data) ? data : undefined;
  } catch {
    return undefined;
  }
};

const moveTokens = (old: Record<string, unknown> | undefined): Pick<SlackMigration, 'tokens' | 'error' | 'signIn'> => {
  const clientId = defaultClientId();
  const record = old ? parseRecord({ authed_at: new Date().toISOString(), ...old, client_id: clientId }) : undefined;
  if (!record) {
    return {
      tokens: 'removed',
      error: clientId
        ? "the old Slack sign-in was unreadable or didn't name its workspace"
        : 'AGENT_SLACK_CLIENT_ID is not set, so the sign-in could never be refreshed',
      signIn: authCommand()
    };
  }
  if (readRecord(record.team_id)) {
    return { tokens: 'kept' };
  }
  saveRecord(record);
  return { tokens: 'moved' };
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
  writeFileAtomic(map, withTeam(text, team));
  return 'stamped';
};

export const migrateSlackWorkspaces = (): SlackMigration => {
  try {
    if (!existsSync(legacyFile())) {
      return { tokens: 'none', map: 'none' };
    }
    const old = readLegacy();
    const team = typeof old?.team_id === 'string' && old.team_id !== '' ? old.team_id : undefined;
    const tokens = moveTokens(old);
    const map = stampMap(team);
    rmSync(legacyFile(), { force: true });
    return { ...tokens, ...(team ? { team } : {}), map };
  } catch (error) {
    return {
      tokens: 'none',
      map: 'none',
      error: `the Slack step stopped (${error instanceof Error ? error.message : String(error)}); run the upgrade again`
    };
  }
};
