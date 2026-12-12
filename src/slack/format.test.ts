import { expect, test } from 'bun:test';
import { formatMessage } from './format';

test("a formatted message keeps its author's id and a bot's marker beside the display name", () => {
  const ctx = { channelName: 'ext-acme', channelId: 'C1', users: new Map([['U1', { id: 'U1', name: 'ada' }]]) };
  expect(formatMessage({ type: 'message', user: 'U1', text: 'hi', ts: '1.000100' }, ctx)).toMatchObject({
    user: 'ada',
    user_id: 'U1'
  });
  expect(
    formatMessage({ type: 'message', bot_id: 'B1', username: 'Tracker', text: 'hi', ts: '1.000200' }, ctx)
  ).toMatchObject({ user: 'Tracker', bot_id: 'B1' });
});
