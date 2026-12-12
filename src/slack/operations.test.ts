import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slackSecretsDir } from './config';
import { channel, fakeSlack, signIn } from './fixture';
import { getBatchHistory, getWhoami, writeBatchDir } from './operations';

let restore = (): void => {};

afterEach(() => {
  restore();
  rmSync(slackSecretsDir(), { recursive: true, force: true });
});

test('an agent never signed in to Slack reads as not connected rather than an error', async () => {
  rmSync(slackSecretsDir(), { recursive: true, force: true });
  expect(await getWhoami()).toMatchObject({ connected: false });
});

test("one channel's failed read never sinks the batch, and a shared channel's exports stay apart", async () => {
  const shared = channel('C0SHARED', 'shared');
  signIn('T0ACME');
  signIn('T0GLOBEX');
  restore = fakeSlack([
    { team: 'T0ACME', domain: 'acme', name: 'Acme', user: 'ada', channels: [shared, channel('C0OK', 'ok')] },
    {
      team: 'T0GLOBEX',
      domain: 'globex',
      name: 'Globex',
      user: 'ada.g',
      channels: [shared, channel('C0DOWN', 'down')],
      failing: ['conversations.history']
    }
  ]).restore;

  const batch = await getBatchHistory({ channels: ['ok', 'down'] });
  expect(batch.channels.map((each) => `${each.workspace} #${each.channel}`)).toEqual(['acme #ok']);
  expect(batch).toMatchObject({ requested: 2, resolved: 1 });
  expect(batch.unavailable).toMatchObject([{ workspace: 'globex', channel: 'down' }]);

  const dir = mkdtempSync(join(tmpdir(), 'slack-export-'));
  const both = [
    { workspace: 'acme', channel: 'shared', channel_id: 'C0SHARED', count: 0, messages: [] },
    { workspace: 'globex', channel: 'shared', channel_id: 'C0SHARED', count: 0, messages: [] }
  ];
  await writeBatchDir(both, dir, 'json');
  expect(readdirSync(dir).sort()).toEqual(['acme.C0SHARED.json', 'globex.C0SHARED.json']);
  rmSync(dir, { recursive: true, force: true });
});
