import { describe, expect, test } from 'bun:test';
import { parseSecretValue, secretRef } from '@/shared/keystore/adapter';

describe('parseSecretValue', () => {
  test('reads a reference to a known store', () => {
    expect(parseSecretValue(secretRef('system'))).toEqual({ kind: 'ref', adapter: 'system' });
    expect(secretRef('system')).toBe('@secret:system');
  });

  test('leaves every value that does not start with the prefix plain', () => {
    [
      'postgres://u:p@h/db',
      'keychain:x',
      'op://Vault/Item/field',
      '@secretly',
      '@SECRET:system',
      ' @secret:system',
      ''
    ].forEach((value) => expect(parseSecretValue(value)).toEqual({ kind: 'plain' }));
  });

  test('never uses a value that starts like a reference but names no known store', () => {
    [
      '@secret:',
      '@secret:vault',
      '@secret:system/',
      '@secret:system/AGENT_DB_ACME',
      '@secret:system ',
      '@secret:toString'
    ].forEach((value) => expect(parseSecretValue(value).kind).toBe('invalid'));
  });

  test('says why a reference is broken without repeating the value', () => {
    const parsed = parseSecretValue('@secret:vault/hunter2-password');
    expect(parsed.kind === 'invalid' && parsed.reason).not.toContain('hunter2');
  });
});
