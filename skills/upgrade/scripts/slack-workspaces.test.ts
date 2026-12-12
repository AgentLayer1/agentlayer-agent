import { FOLDERS } from '@/config';
import { slackRecordFile, slackSecretsDir } from '@/slack/config';
import { channel, fakeSlack, type FakeWorkspace } from '@/slack/fixture';
import { readRecord, readStore } from '@/slack/store';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { migrateSlackWorkspaces } from './slack-workspaces';

const ACME: FakeWorkspace = {
  team: 'T0ACME',
  domain: 'acme',
  name: 'Acme',
  user: 'ada',
  channels: [channel('C0EXTACME', 'ext-initech')]
};

const legacy = (): string => resolve(slackSecretsDir(), 'slack-tokens.json');
const concept = (name: string): string => resolve(FOLDERS.CONCEPTS, name);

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
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user_id: 'UT0ACME',
      team_id: 'T0ACME',
      team_name: 'Acme',
      scope: 'channels:history,channels:read',
      authed_at: '2026-06-01T00:00:00.000Z',
      ...fields
    })
  );

const MAP = '---\ntitle: Slack Channels\n---\n\n## External\n- ext-initech\n';

let restore = (): void => {};

const clear = (): void => {
  restore();
  [
    slackSecretsDir(),
    FOLDERS.CONCEPTS,
    resolve(FOLDERS.KNOWLEDGE, 'user', 'profile.md'),
    resolve(FOLDERS.KNOWLEDGE, 'raw', 'sessions', '2026-06-01.md')
  ].forEach((path) => rmSync(path, { recursive: true, force: true }));
};

beforeEach(() => {
  clear();
  process.env.AGENT_SLACK_CLIENT_ID = 'A0DEFAULT';
  restore = fakeSlack([ACME]).restore;
});

afterEach(() => {
  clear();
  delete process.env.AGENT_SLACK_CLIENT_ID;
});

describe('the 1.4.0 Slack step', () => {
  test('a home that never used Slack is left as it is', async () => {
    expect(await migrateSlackWorkspaces()).toEqual({ tokens: 'none', map: 'none', linksRewritten: [] });
  });

  test("the one sign-in becomes its workspace's file, and the map becomes that workspace's, links and all", async () => {
    oldSignIn();
    write(concept('slack-channels.md'), MAP);
    write(resolve(FOLDERS.KNOWLEDGE, 'user', 'profile.md'), 'See [[concepts/slack-channels|the map]].\n');
    write(resolve(FOLDERS.KNOWLEDGE, 'raw', 'sessions', '2026-06-01.md'), 'Made [[concepts/slack-channels]].\n');

    expect(await migrateSlackWorkspaces()).toEqual({
      tokens: 'moved',
      workspace: 'acme',
      verified: true,
      map: 'stamped',
      mapFile: 'concepts/slack-channels-acme.md',
      linksRewritten: ['user/profile.md']
    });
    expect(existsSync(legacy())).toBe(false);
    expect(statSync(slackRecordFile('T0ACME')).mode & 0o777).toBe(0o600);
    expect(readRecord('T0ACME')).toMatchObject({ client_id: 'A0DEFAULT', authed_at: '2026-06-01T00:00:00.000Z' });
    expect(existsSync(concept('slack-channels.md'))).toBe(false);
    expect(readFileSync(concept('slack-channels-acme.md'), 'utf-8')).toContain('slack_team: T0ACME\n---');
    expect(readFileSync(resolve(FOLDERS.KNOWLEDGE, 'user', 'profile.md'), 'utf-8')).toContain(
      '[[concepts/slack-channels-acme|the map]]'
    );
    expect(readFileSync(resolve(FOLDERS.KNOWLEDGE, 'raw', 'sessions', '2026-06-01.md'), 'utf-8')).toContain(
      '[[concepts/slack-channels]]'
    );

    expect(await migrateSlackWorkspaces()).toEqual({ tokens: 'none', map: 'none', linksRewritten: [] });
  });

  test('an old sign-in that names no workspace asks Slack which it is', async () => {
    oldSignIn({ team_id: undefined, user_id: undefined });
    expect(await migrateSlackWorkspaces()).toMatchObject({ tokens: 'moved', workspace: 'acme', verified: true });
    expect(readRecord('T0ACME')?.user_id).toBe('UT0ACME');
  });

  test("a sign-in Slack no longer accepts still moves, and the report says how to replace it; its map waits", async () => {
    restore();
    restore = fakeSlack([{ ...ACME, revoked: true }]).restore;
    oldSignIn();
    write(concept('slack-channels.md'), MAP);
    const report = await migrateSlackWorkspaces();
    expect(report).toMatchObject({ tokens: 'moved', verified: false, map: 'left', mapFile: 'concepts/slack-channels.md' });
    expect(report.signIn).toContain('slack auth --team=T0ACME');
    expect(existsSync(legacy())).toBe(false);
  });

  test("an old file that can't be moved is deleted, with the command to sign in again", async () => {
    write(legacy(), 'not json');
    expect(await migrateSlackWorkspaces()).toMatchObject({ tokens: 'removed', signIn: expect.stringContaining('slack auth') });
    expect(existsSync(legacy())).toBe(false);
    expect(readStore().records).toEqual([]);

    delete process.env.AGENT_SLACK_CLIENT_ID;
    oldSignIn();
    expect(await migrateSlackWorkspaces()).toMatchObject({ tokens: 'removed', error: expect.stringContaining('AGENT_SLACK_CLIENT_ID') });
  });

  test("a map whose new name is taken is left beside it, and a re-run finishes once it isn't", async () => {
    oldSignIn();
    write(concept('slack-channels.md'), MAP);
    write(concept('slack-channels-acme.md'), '# mine\n');
    expect(await migrateSlackWorkspaces()).toMatchObject({ tokens: 'moved', map: 'clash' });
    expect(existsSync(concept('slack-channels.md'))).toBe(true);

    rmSync(concept('slack-channels-acme.md'));
    expect(await migrateSlackWorkspaces()).toMatchObject({ tokens: 'none', map: 'stamped' });
  });
});
