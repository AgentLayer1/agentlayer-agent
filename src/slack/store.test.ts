import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { slackRecordFile, slackSecretsDir } from './config';
import { signIn } from './fixture';
import { readRecord, readStore, saveRecord } from './store';

const clear = (): void => {
  rmSync(slackSecretsDir(), { recursive: true, force: true });
};

beforeEach(clear);
afterEach(clear);

describe('the Slack sign-in store', () => {
  test('a sign-in is filed under its team, readable only by the owner, and signing in again keeps the first authed_at', () => {
    signIn('T0ACME', { authed_at: '2026-01-01T00:00:00.000Z' });
    expect(statSync(slackRecordFile('T0ACME')).mode & 0o777).toBe(0o600);
    signIn('T0ACME', { access_token: 'xoxp-second', authed_at: '2026-12-12T00:00:00.000Z' });
    expect(readRecord('T0ACME')).toMatchObject({ access_token: 'xoxp-second', authed_at: '2026-01-01T00:00:00.000Z' });
  });

  test('a refresh write lands only while the file still holds the refresh token it spent', () => {
    const first = signIn('T0ACME', { refresh_token: 'xoxe-old' });
    expect(saveRecord({ ...first, refresh_token: 'xoxe-mine' }, 'xoxe-old').refresh_token).toBe('xoxe-mine');
    const kept = saveRecord({ ...first, refresh_token: 'xoxe-late' }, 'xoxe-old');
    expect(kept.refresh_token).toBe('xoxe-mine');
    expect(readRecord('T0ACME')?.refresh_token).toBe('xoxe-mine');
  });

  test("lists only sign-ins, in team order, skipping lease and temp files and naming a file that isn't one", () => {
    signIn('T0GLOBEX');
    signIn('T0ACME');
    mkdirSync(slackSecretsDir(), { recursive: true });
    writeFileSync(`${slackRecordFile('T0ACME')}.lock`, '1 lease');
    writeFileSync(`${slackRecordFile('T0ACME')}.123.abc.tmp`, '{}');
    writeFileSync(resolve(slackSecretsDir(), 'notes.json'), '{"hello":"world"}');
    const { records, broken } = readStore();
    expect(records.map((record) => record.team_id)).toEqual(['T0ACME', 'T0GLOBEX']);
    expect(broken.map((entry) => entry.file)).toEqual(['notes.json']);
  });
});
