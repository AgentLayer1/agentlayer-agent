import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { slackSecretsDir } from './config';
import { channel, fakeSlack, signIn, type FakeWorkspace } from './fixture';
import { getChannels, getWhoami } from './operations';
import { parseSlackUrl, resolveChannel, resolveChannels } from './resolve';

const ACME: FakeWorkspace = {
  team: 'T0ACME',
  domain: 'acme',
  name: 'Acme',
  user: 'ada',
  channels: [channel('C0GENERAL1', 'general'), channel('C0EXTACME', 'ext-initech')]
};
const GLOBEX: FakeWorkspace = {
  team: 'T0GLOBEX',
  domain: 'globex',
  name: 'Globex',
  user: 'ada.g',
  channels: [channel('C0GENERAL2', 'general'), channel('C0ENG', 'eng')]
};

let restore = (): void => {};

beforeEach(() => {
  rmSync(slackSecretsDir(), { recursive: true, force: true });
});

afterEach(() => {
  restore();
  rmSync(slackSecretsDir(), { recursive: true, force: true });
});

const twoWorkspaces = (...extra: FakeWorkspace[]): string[] => {
  [ACME, GLOBEX, ...extra].forEach((workspace) => signIn(workspace.team));
  const slack = fakeSlack([ACME, GLOBEX, ...extra]);
  restore = slack.restore;
  return slack.calls;
};

describe('parseSlackUrl', () => {
  test('a channel link names its workspace by host', () => {
    expect(parseSlackUrl('https://lazer-blaster.slack.com/archives/C058X4F6VAL')).toEqual({
      domain: 'lazer-blaster',
      channel: 'C058X4F6VAL'
    });
  });

  test("a reply link's thread is its root, and a message link's is the message", () => {
    expect(
      parseSlackUrl('https://acme.slack.com/archives/C0EXTACME/p1767225700000200?thread_ts=1767225600.000100&cid=C0EXTACME')
    ).toMatchObject({ thread_ts: '1767225600.000100' });
    expect(parseSlackUrl('https://acme.slack.com/archives/C0EXTACME/p1767225600000100')).toMatchObject({
      thread_ts: '1767225600.000100'
    });
  });

  test('an app.slack.com link names its team', () => {
    expect(parseSlackUrl('https://app.slack.com/client/T0GLOBEX/C0ENG')).toEqual({ team: 'T0GLOBEX', channel: 'C0ENG' });
  });

  test('a name, an id, or a link elsewhere is no Slack link', () => {
    expect(parseSlackUrl('general')).toBeUndefined();
    expect(parseSlackUrl('C0ENG')).toBeUndefined();
    expect(parseSlackUrl('https://notslack.com/archives/C0ENG')).toBeUndefined();
  });
});

describe('resolving a channel across workspaces', () => {
  test("a link reads from the workspace its host names, without probing the others", async () => {
    const calls = twoWorkspaces();
    const target = await resolveChannel('https://globex.slack.com/archives/C0ENG');
    expect([target.workspace.workspace, target.name]).toEqual(['globex', 'eng']);
    expect(calls).not.toContain('T0ACME conversations.info');
  });

  test('a link whose host names no signed-in workspace (a renamed one) is found by its id', async () => {
    twoWorkspaces();
    const target = await resolveChannel('https://old-acme.slack.com/archives/C0EXTACME');
    expect(target.workspace.workspace).toBe('acme');
  });

  test('a bare id is probed in each workspace, and a name only one workspace has is found there', async () => {
    twoWorkspaces();
    expect((await resolveChannel('C0ENG')).workspace.workspace).toBe('globex');
    expect((await resolveChannel('#ext-initech')).workspace.workspace).toBe('acme');
  });

  test('a name two workspaces have is ambiguous, never guessed, until a workspace is named', async () => {
    twoWorkspaces();
    await expect(resolveChannel('general')).rejects.toThrow('more than one Slack workspace (acme, globex)');
    const { targets, ambiguous } = await resolveChannels(['general', 'eng', 'nowhere']);
    expect(targets.map((target) => target.name)).toEqual(['eng']);
    expect(ambiguous).toEqual([{ channel: 'general', workspaces: ['acme', 'globex'] }]);
    expect((await resolveChannel('general', 'Globex')).id).toBe('C0GENERAL2');
  });

  test('a workspace filter that matches nothing names what is signed in', async () => {
    twoWorkspaces();
    await expect(resolveChannels(['eng'], 'initech')).rejects.toThrow('Signed in: acme, globex');
  });
});

describe('one dead sign-in never hides the others', () => {
  const REVOKED: FakeWorkspace = { ...ACME, team: 'T0REVOKED', domain: 'umbrella', revoked: true };

  test('whoami lists every workspace, the revoked one with its error and how to sign in again', async () => {
    twoWorkspaces(REVOKED);
    const me = await getWhoami();
    expect(me.connected).toBe(true);
    const workspaces = me.connected ? me.workspaces : [];
    expect(workspaces.map((each) => [each.workspace, each.ok])).toEqual([
      ['acme', true],
      ['globex', true],
      ['T0REVOKED', false]
    ]);
    expect(workspaces[0]).toMatchObject({ user_id: 'UT0ACME', url: 'https://acme.slack.com/' });
    expect(workspaces[2]).toMatchObject({ ok: false, error: expect.stringContaining('slack auth --team=T0REVOKED') });
  });

  test('a fan-out read returns what it could reach and names what it could not', async () => {
    twoWorkspaces(REVOKED);
    const { channels, unavailable } = await getChannels();
    expect(channels.map((each) => `${each.workspace}/${each.name}`)).toEqual([
      'acme/ext-initech',
      'acme/general',
      'globex/eng',
      'globex/general'
    ]);
    expect(unavailable.map((each) => each.workspace)).toEqual(['T0REVOKED']);
  });
});
