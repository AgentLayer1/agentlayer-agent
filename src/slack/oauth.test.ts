import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { slackSecretsDir } from './config';
import { fakeSlack, signIn } from './fixture';
import { accessToken } from './oauth';
import { readRecord } from './store';

const expired = { access_token: 'xoxp-stale', refresh_token: 'xoxe-old', expires_at: 1 };

let restore = (): void => {};

beforeEach(() => {
  rmSync(slackSecretsDir(), { recursive: true, force: true });
});

afterEach(() => {
  restore();
  rmSync(slackSecretsDir(), { recursive: true, force: true });
});

describe('accessToken', () => {
  test('a fresh token is used as it is, with no refresh', async () => {
    signIn('T0ACME');
    const slack = fakeSlack([]);
    restore = slack.restore;
    expect(await accessToken('T0ACME')).toBe('xoxp-T0ACME');
    expect(slack.calls).toEqual([]);
  });

  test("parallel reads of an expired workspace share one refresh, made with that sign-in's own app", async () => {
    signIn('T0ACME', { ...expired, client_id: 'A0OTHERAPP' });
    const apps: Array<string | null> = [];
    const slack = fakeSlack([], async (body) => {
      apps.push(body.get('client_id'));
      await new Promise((resolveSoon) => setTimeout(resolveSoon, 5));
      return { ok: true, access_token: 'xoxp-new', refresh_token: 'xoxe-new', expires_in: 43200, scope: 'channels:read' };
    });
    restore = slack.restore;
    const tokens = await Promise.all(Array.from({ length: 5 }, () => accessToken('T0ACME')));
    expect(new Set(tokens)).toEqual(new Set(['xoxp-new']));
    expect(slack.calls).toEqual(['oauth refresh_token']);
    expect(apps).toEqual(['A0OTHERAPP']);
    expect(readRecord('T0ACME')?.refresh_token).toBe('xoxe-new');
  });

  test('a refresh that lost the race to another process uses the tokens that process saved', async () => {
    signIn('T0ACME', expired);
    const slack = fakeSlack([], () => {
      signIn('T0ACME', { access_token: 'xoxp-theirs', refresh_token: 'xoxe-theirs' });
      return { ok: false, error: 'invalid_refresh_token' };
    });
    restore = slack.restore;
    expect(await accessToken('T0ACME')).toBe('xoxp-theirs');
  });

  test('a refresh that crossed a new sign-in keeps the sign-in', async () => {
    signIn('T0ACME', expired);
    const slack = fakeSlack([], () => {
      signIn('T0ACME', { access_token: 'xoxp-signin', refresh_token: 'xoxe-signin' });
      return { ok: true, access_token: 'xoxp-rotated', refresh_token: 'xoxe-rotated', expires_in: 43200, scope: 'channels:read' };
    });
    restore = slack.restore;
    expect(await accessToken('T0ACME')).toBe('xoxp-signin');
    expect(readRecord('T0ACME')?.refresh_token).toBe('xoxe-signin');
  });

  test('a refresh Slack refuses says how to sign in again, naming the workspace', async () => {
    signIn('T0ACME', expired);
    const slack = fakeSlack([]);
    restore = slack.restore;
    await expect(accessToken('T0ACME')).rejects.toThrow('slack auth --team=T0ACME');
  });

  test('a workspace never signed in says how to sign in', async () => {
    await expect(accessToken('T0NOBODY')).rejects.toThrow('Not signed in to Slack workspace T0NOBODY');
  });
});
