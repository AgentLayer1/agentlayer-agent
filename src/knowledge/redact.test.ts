import { describe, expect, test } from 'bun:test';
import { redactSecrets } from '@/knowledge/utils';

// Assembled from parts so no secret-shaped literal sits in the source.
const fake = (...parts: string[]): string => parts.join('');
const JWT = fake('eyJhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiJhZGEiLCJyb2xlIjoiYWRtaW4ifQ', '.', 'c2lnbmF0dXJlLXZhbHVlLWhlcmU');

describe('redactSecrets', () => {
  test.each([
    ['a JWT after Bearer', `Authorization: Bearer ${JWT}`, 'c2lnbmF0dXJl'],
    ['a bare JWT', `the session cookie was ${JWT} yesterday`, 'c2lnbmF0dXJl'],
    ['a fine-grained GitHub token', `pat ${fake('github_pat_', '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123')}`, 'github_pat_11'],
    ['a Stripe secret key', `key ${fake('sk', '_live_', '51HxAbCdEfGhIjKlMnOpQrStUv')}`, '51HxAbCdEf'],
    ['an AWS access key id', `aws ${fake('AKIA', 'Z7Q3XK2MBNTW5RLP')}`, 'Z7Q3XK2MBNTW5RLP'],
    ['a Slack bot token', `slack ${fake('xox', 'b-', '1234567890-0987654321-AbCdEfGhIjKlMnOp')}`, 'AbCdEfGhIjKlMnOp']
  ])('redacts %s', (_label, text, secret) => {
    expect(redactSecrets(text)).not.toContain(secret);
  });

  test.each([
    ['a hex key assigned to a name ending in _KEY', fake('SERPAPI', '_KEY=', '3f9c2a7e1b4d8f60a5c3e9d7b2f1a0c4'), '3f9c2a7e1b4d'],
    ['a key whose name ends in _API_KEY', fake('OPENPAGERANK_API', '_KEY=', 'k8s0wc4gso0g8kc0cgc4w8s4'), 'k8s0wc4gso0g'],
    ['a quoted value after a colon', fake('DEPLOY', '_TOKEN: "', 'a1B2c3D4e5F6g7H8i9J0', '"'), 'a1B2c3D4e5F6'],
    ['a lower-case secret name', fake('db', '_password = ', 'correct-horse-battery-7'), 'correct-horse']
  ])('redacts %s', (_label, text, secret) => {
    expect(redactSecrets(text)).not.toContain(secret);
  });

  test.each([
    ['a reference to another variable', 'SERPAPI_KEY: process.env.SERPAPI_KEY'],
    ['a shell expansion', 'GH_TOKEN=${GITHUB_TOKEN_ACME}'],
    ['a name with no value', '`SERPAPI_KEY` — your serpapi.com API key'],
    ['a short value', 'MAX_TOKEN=4096'],
    ['a schema in code', 'BEQUICK_WEBHOOK_TOKEN: z.string().min(1),'],
    ['a string constant', "const SYNC_HISTORY_KEY = 'sync-history';"],
    ['a constant naming another variable', "export const GITHUB_TOKEN_KEY = 'GITHUB_TOKEN_ACME';"],
    ['a property read', 'refresh_token: record.refresh_token,'],
    ['a placeholder', 'ANTHROPIC_API_KEY="your-api-key-here"']
  ])('leaves %s alone', (_label, text) => {
    expect(redactSecrets(text)).toBe(text);
  });

  test('leaves prose, hashes and ordinary dotted names alone', () => {
    const prose = 'Commit a1b2c3d4e5f6a7b8c9d0 bumped next.config.ts and the token budget to 2,000.';
    expect(redactSecrets(prose)).toBe(prose);
  });
});
