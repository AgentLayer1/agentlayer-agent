import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { slackSecretsDir } from './config';
import { getWhoami } from './operations';

test('an agent never signed in to Slack reads as not connected rather than an error', async () => {
  rmSync(slackSecretsDir(), { recursive: true, force: true });
  expect(await getWhoami()).toMatchObject({ connected: false });
});
