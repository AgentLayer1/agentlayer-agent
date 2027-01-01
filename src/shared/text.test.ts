import { describe, expect, test } from 'bun:test';
import { slugify, stripMarkdown, toLf } from './text';

test('stripMarkdown drops italic underscores, never the ones inside a name or a URL', () => {
  expect(stripMarkdown('an _emphasised_ word and _a whole phrase_')).toBe('an emphasised word and a whole phrase');
  expect(stripMarkdown('the AGENT_HOME_TIMEZONE fix, https://github.com/acme/my_cool_repo')).toBe(
    'the AGENT_HOME_TIMEZONE fix, https://github.com/acme/my_cool_repo'
  );
});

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
