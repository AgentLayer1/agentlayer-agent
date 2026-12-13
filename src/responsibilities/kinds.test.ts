import { describe, expect, test } from 'bun:test';
import { KINDS, kindOf } from './kinds';

describe('the kinds table', () => {
  test('a job with no handler, or one no row names, is an agent job', () => {
    expect(kindOf({})).toBe(KINDS.agent);
    expect(kindOf({ handler: 'unknown' })).toBe(KINDS.agent);
  });
});
