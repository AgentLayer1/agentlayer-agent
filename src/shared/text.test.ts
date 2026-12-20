import { describe, expect, test } from 'bun:test';
import { slugify, toLf } from './text';

test('slugify keeps letters and digits, joins the rest with single hyphens, and caps at 50', () => {
  expect(slugify('  Ada’s Q4 plan: draft #2!  ')).toBe('ada-s-q4-plan-draft-2');
  expect(slugify('—')).toBe('');
  expect(slugify('x'.repeat(60))).toHaveLength(50);
});

describe('toLf', () => {
  test('turns CRLF into LF and leaves LF and a lone CR alone', () => {
    expect(toLf('a\r\nb\r\n')).toBe('a\nb\n');
    expect(toLf('a\nb\n')).toBe('a\nb\n');
    expect(toLf('a\rb')).toBe('a\rb');
  });
});
