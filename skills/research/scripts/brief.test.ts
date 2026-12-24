import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateNames } from '../../../mods/shared/private-names';
import { homeNames, refusals } from './brief';

const names = privateNames(['/Users/ada/Documents/Agents/Nova', '/Users/ada/Developer/Globex/billing-api'], 'Names:\n- Nova Labs');

describe('research brief check', () => {
  test('a generic sub-question with dates and prices passes', () => {
    const brief = [
      'Sub-question: which senior health plans in Malaysia cover pre-existing conditions after age 65?',
      'Angle: skeptic. Find exclusions and claim denials, 2025-01-01 onwards, premiums over RM 3,000 a year.',
      'Window: the 2019-2024 claim data',
      'Place: Malaysia'
    ].join('\n');
    expect(refusals(brief, names)).toEqual([]);
  });

  test('each private detail is refused with its line', () => {
    const brief = [
      'Ask Globex billing about payouts',
      'Contact ada@acme.example',
      'Call +60 12-345 6789',
      'See fp-013 for the figures',
      'token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
    ].join('\n');
    expect(refusals(brief, names).map(({ line, reason }) => [line, reason])).toEqual([
      [1, 'a private name from the home or its code folders'],
      [2, 'an email address'],
      [3, 'a long number (a phone, an account or registration number)'],
      [4, 'a task id from the home'],
      [5, 'a secret or key']
    ]);
  });

  test("a long number passes inside a source's address, where every other rule still holds", () => {
    const brief = [
      '1. It shipped in May. https://news.example.com/item?id=46512345 "it shipped in May"',
      '2. The guide covers it. https://support.example.com/guide/apd12345678/mac "see the guide"',
      '3. Call 012-345 6789. https://news.example.com/item?id=46512345',
      '4. Payouts. https://globex.example/item?id=46512345',
      '5. Contact. https://news.example.com/?to=ada@acme.example'
    ].join('\n');
    expect(refusals(brief, names).map(({ line, reason }) => [line, reason])).toEqual([
      [3, 'a long number (a phone, an account or registration number)'],
      [4, 'a private name from the home or its code folders'],
      [5, 'an email address']
    ]);
  });

  test('a name the operator made public passes', () => {
    expect(refusals('What do reviewers say about Nova Labs?', names)).toEqual([]);
  });

  test("the home's names include the folders its settings grant, less what public.md lists", () => {
    const home = mkdtempSync(join(tmpdir(), 'research-names-'));
    const preload = process.env.AGENT_HOME;
    process.env.AGENT_HOME = home;
    try {
      mkdirSync(join(home, '.claude'), { recursive: true });
      mkdirSync(join(home, 'knowledge'), { recursive: true });
      writeFileSync(
        join(home, '.claude', 'settings.local.json'),
        JSON.stringify({ permissions: { additionalDirectories: ['/Users/ada/Developer/Globex/billing-api', '/Users/ada/Developer/Initech'] } })
      );
      writeFileSync(join(home, 'knowledge', 'public.md'), '## Names\n- Initech\n');
      const found = homeNames();
      expect(found).toContain('globex');
      expect(found).not.toContain('initech');
      expect(refusals('How does Globex price payouts?', found)).toHaveLength(1);
    } finally {
      process.env.AGENT_HOME = preload;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
