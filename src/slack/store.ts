/**
 * The Slack sign-ins: one `<team_id>.json` per workspace in the deny-gated `secrets/slack/`, so one workspace's refresh
 * never rewrites another's, and signing out of one is deleting its file.
 */
import { mkdirSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { readJsonData, withLease } from '@/shared/update-json';
import { writeJsonAtomic } from '@/shared/utils';
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { slackRecordFile, slackSecretsDir } from './config';
import type { SlackRecord } from './types';

const STRINGS = ['team_id', 'user_id', 'client_id', 'access_token', 'refresh_token', 'scope', 'authed_at'] as const;

export const parseRecord = (data: unknown): SlackRecord | undefined =>
  isRecord(data) &&
  STRINGS.every((key) => typeof data[key] === 'string' && data[key] !== '') &&
  typeof data.expires_at === 'number'
    ? {
        team_id: String(data.team_id),
        user_id: String(data.user_id),
        client_id: String(data.client_id),
        access_token: String(data.access_token),
        refresh_token: String(data.refresh_token),
        expires_at: data.expires_at,
        scope: String(data.scope),
        authed_at: String(data.authed_at)
      }
    : undefined;

const readFile = (path: string): SlackRecord | undefined => {
  try {
    return parseRecord(readJsonData(path));
  } catch {
    return undefined;
  }
};

/** A file in the store that isn't a sign-in: named so the operator can remove it, never read past silently. */
export interface BrokenRecord {
  file: string;
  error: string;
}

/**
 * Every sign-in, in team-id order, and the files that hold none. Only `*.json` counts: the lease's `.lock` and the
 * atomic writer's `.tmp` files share the folder.
 */
export const readStore = (): { records: SlackRecord[]; broken: BrokenRecord[] } => {
  const dir = slackSecretsDir();
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .sort()
    : [];
  const read = files.map((file) => ({ file, record: readFile(slackRecordFile(file.slice(0, -5))) }));
  return {
    records: read.flatMap(({ record }) => (record ? [record] : [])),
    broken: read.flatMap(({ file, record }) =>
      record
        ? []
        : [
            {
              file,
              error:
                `${file} in ${dir} is not a Slack sign-in. If it's slack-tokens.json, from before 1.4.0, run ` +
                'the upgrade, which moves it; otherwise remove it and sign in again.'
            }
          ]
    )
  };
};

export const readRecord = (team: string): SlackRecord | undefined => readFile(slackRecordFile(team));

const ensureDir = (): void => {
  const dir = slackSecretsDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
  }
};

/**
 * Writes a sign-in under its file's lease and returns what the file holds afterwards. With `replaces`, the write is a
 * compare-and-swap: it lands only while the file still holds that refresh token, so a refresh never overwrites
 * another process's rotation or a newer sign-in, and never brings back a workspace signed out meanwhile (it throws). A
 * first sign-in to a workspace keeps no earlier `authed_at`; a later one keeps the first.
 */
export const saveRecord = (record: SlackRecord, replaces?: string): SlackRecord => {
  ensureDir();
  const path = slackRecordFile(record.team_id);
  return withLease(path, (held) => {
    const current = readFile(path);
    if (replaces !== undefined && current?.refresh_token !== replaces) {
      if (!current) {
        throw new Error(`Slack workspace ${record.team_id} was signed out while its token refreshed.`);
      }
      return current;
    }
    const next = { ...record, authed_at: current?.authed_at ?? record.authed_at };
    held();
    writeJsonAtomic(path, next, 0o600);
    return next;
  });
};
