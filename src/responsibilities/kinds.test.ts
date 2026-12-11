import { describe, expect, test } from 'bun:test';
import { HANDLER } from '@/responsibilities/schema';
import { KINDS, kindOf } from './kinds';

describe('the kinds table', () => {
  test('a job with no handler, or one no row names, is an agent job', () => {
    expect(kindOf({})).toBe(KINDS.agent);
    expect(kindOf({ handler: 'unknown' })).toBe(KINDS.agent);
  });

  test('every handler a file may name has its own row, and the built-in brain has one no file names', () => {
    expect(Object.values(HANDLER).map((handler) => kindOf({ handler }).kind)).toEqual(Object.values(HANDLER));
    expect(Object.keys(KINDS).sort()).toEqual(['agent', 'brain', ...Object.values(HANDLER)].sort());
  });
});
