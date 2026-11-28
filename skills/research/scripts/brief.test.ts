import { describe, expect, test } from 'bun:test';
import { privateNames } from '../../../mods/shared/private-names';
import { refusals } from './brief';

const names = privateNames(['/Users/ada/Documents/Agents/Nova', '/Users/ada/Developer/Globex/billing-api'], 'Names:\n- Nova Labs');

describe('research brief check', () => {
  test('a generic sub-question with dates and prices passes', () => {
    const brief = [
      'Sub-question: which senior health plans in Malaysia cover pre-existing conditions after age 65?',
      'Angle: skeptic. Find exclusions and claim denials, 2025-01-01 onwards, premiums over RM 3,000 a year.',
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

  test('a name the operator made public passes', () => {
    expect(refusals('What do reviewers say about Nova Labs?', names)).toEqual([]);
  });
});
