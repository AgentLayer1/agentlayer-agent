import { FOLDERS } from '@/config';
import { slackRecordFile, slackSecretsDir } from '@/slack/config';
import { signIn } from '@/slack/fixture';
import { readRecord, readStore } from '@/slack/store';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { migrateSlackWorkspaces } from './slack-workspaces';

const legacy = (): string => resolve(slackSecretsDir(), 'slack-tokens.json');
const map = (): string => resolve(FOLDERS.CONCEPTS, 'slack-channels.md');

const write = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const oldSignIn = (fields: Record<string, unknown> = {}): void =>
  write(
    legacy(),
    JSON.stringify({
      access_token: 'xoxp-T0ACME',
      refresh_token: 'xoxe-T0ACME',
      expires_at: 1_900_000_000,
      user_id: 'UT0ACME',
      team_id: 'T0ACME',
      team_name: 'Acme',
      scope: 'channels:history,channels:read',
      authed_at: '2026-06-01T00:00:00.000Z',
      ...fields
    })
  );

const MAP = '---\ntitle: Slack Channels\n---\n\n## External\n- ext-initech\n';

const clear = (): void => {
  [slackSecretsDir(), FOLDERS.CONCEPTS].forEach((path) => rmSync(path, { recursive: true, force: true }));
};

beforeEach(() => {
  clear();
  process.env.AGENT_SLACK_CLIENT_ID = 'A0DEFAULT';
});

afterEach(() => {
  clear();
  delete process.env.AGENT_SLACK_CLIENT_ID;
});

describe('the 1.4.0 Slack step', () => {
  test('a home that never used Slack is left as it is', () => {
    expect(migrateSlackWorkspaces()).toEqual({ tokens: 'none', map: 'none' });
  });

  test("the one sign-in becomes its workspace's file, and the map, under the same name, names that workspace", () => {
    oldSignIn();
    write(map(), MAP);

    expect(migrateSlackWorkspaces()).toEqual({ tokens: 'moved', team: 'T0ACME', map: 'stamped' });
    expect(existsSync(legacy())).toBe(false);
    expect(statSync(slackRecordFile('T0ACME')).mode & 0o777).toBe(0o600);
    expect(readRecord('T0ACME')).toMatchObject({ client_id: 'A0DEFAULT', authed_at: '2026-06-01T00:00:00.000Z' });
    expect(readFileSync(map(), 'utf-8')).toBe(
      '---\ntitle: Slack Channels\nslack_team: T0ACME\n---\n\n## External\n- ext-initech\n'
    );

    expect(migrateSlackWorkspaces()).toEqual({ tokens: 'none', map: 'none' });
  });

  test('a sign-in made since, for the same workspace, is newer and stays', () => {
    signIn('T0ACME', { access_token: 'xoxp-fresh', refresh_token: 'xoxe-fresh', client_id: 'A0OTHER' });
    oldSignIn();
    expect(migrateSlackWorkspaces()).toMatchObject({ tokens: 'kept', team: 'T0ACME' });
    expect(readRecord('T0ACME')).toMatchObject({ refresh_token: 'xoxe-fresh', client_id: 'A0OTHER' });
    expect(existsSync(legacy())).toBe(false);
  });

  test("an old file that can't be moved is deleted with the command to sign in again; its map still gets its team", () => {
    signIn('T0OTHER');
    oldSignIn({ user_id: undefined });
    write(map(), MAP);
    expect(migrateSlackWorkspaces()).toMatchObject({
      tokens: 'removed',
      team: 'T0ACME',
      signIn: expect.stringContaining('slack auth'),
      map: 'stamped'
    });
    expect(readFileSync(map(), 'utf-8')).toContain('slack_team: T0ACME');
    expect(existsSync(legacy())).toBe(false);
    expect(readStore().records.map((record) => record.team_id)).toEqual(['T0OTHER']);

    delete process.env.AGENT_SLACK_CLIENT_ID;
    oldSignIn();
    expect(migrateSlackWorkspaces()).toMatchObject({
      tokens: 'removed',
      error: expect.stringContaining('AGENT_SLACK_CLIENT_ID')
    });
  });

  test('an old file naming no team leaves the map for the slack skill to ask about, never another sign-in', () => {
    signIn('T0OTHER');
    oldSignIn({ team_id: undefined });
    write(map(), MAP);
    expect(migrateSlackWorkspaces()).toMatchObject({ tokens: 'removed', map: 'left' });
    expect(readFileSync(map(), 'utf-8')).toBe(MAP);
  });

  test('a step that fails reports it instead of failing the upgrade', () => {
    mkdirSync(resolve(legacy(), 'not-a-file'), { recursive: true });
    expect(migrateSlackWorkspaces()).toMatchObject({ error: expect.stringContaining('run the upgrade again') });
  });
});
