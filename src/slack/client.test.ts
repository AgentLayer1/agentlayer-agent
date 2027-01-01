import { afterEach, beforeEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { searchMessages, thread } from './client';
import { slackSecretsDir } from './config';
import { signIn } from './fixture';

const real = globalThis.fetch;

const answer = (body: (params: URLSearchParams) => object): void => {
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) =>
      Response.json({ ok: true, ...body(new URL(input instanceof Request ? input.url : input.toString()).searchParams) }),
    { preconnect: real.preconnect }
  );
};

beforeEach(() => {
  signIn('T0ACME');
});

afterEach(() => {
  globalThis.fetch = real;
  rmSync(slackSecretsDir(), { recursive: true, force: true });
});

test('a long thread is read to its newest reply', async () => {
  const messages = Array.from({ length: 250 }, (_unused, index) => ({ ts: `${index}`, text: `m${index}` }));
  answer((params) => {
    const from = Number(params.get('cursor') ?? 0);
    const next = from + Number(params.get('limit'));
    return { messages: messages.slice(from, next), response_metadata: { next_cursor: next < messages.length ? `${next}` : '' } };
  });
  const read = await thread('T0ACME', 'C0', '0');
  expect(read).toHaveLength(250);
  expect(read.at(-1)?.text).toBe('m249');
});

test('a search leaves direct messages out', async () => {
  const match = (name: string, flags: object) => ({ ts: '1', text: name, channel: { id: name, name, ...flags } });
  answer(() => ({ messages: { total: 3, matches: [match('general', {}), match('grace', { is_im: true }), match('group', { is_mpim: true })] } }));
  const found = await searchMessages('T0ACME', 'launch');
  expect(found.matches.map(({ text }) => text)).toEqual(['general']);
  expect(found.more, 'all three came, so leaving two out is no sign of more').toBe(false);
});
