import { FOLDERS } from '@/config';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { externalIn, listedIn, mapFor, parseSections, teamOf, unmappedChannels } from './channel-map';

const MAP = `---
title: Slack Channels — acme
slack_team: T0ACME
---

# Slack Channels

- this-intro-bullet — not a channel

## External
- ext-acme — Acme Corp
- \`ext-globex\`
- #ext-initech

## Team
* team-eng
- C0TEAMID

## External (customers)
- cust-umbrella

## Uncategorized
`;

describe('parseSections', () => {
  test('reads bullets under each section, tolerating backticks, # and notes, and skips prose above the first', () => {
    expect([...parseSections(MAP)]).toEqual([
      ['External', ['ext-acme', 'ext-globex', 'ext-initech']],
      ['Team', ['team-eng', 'C0TEAMID']],
      ['External (customers)', ['cust-umbrella']],
      ['Uncategorized', []]
    ]);
  });

  test('a file with no section lists nothing', () => {
    expect(parseSections('# Slack Channels\n\n- ext-acme\n').size).toBe(0);
  });
});

describe('a map and its workspace', () => {
  const concepts = (): string => FOLDERS.CONCEPTS;
  const write = (name: string, text: string): void => {
    mkdirSync(concepts(), { recursive: true });
    writeFileSync(resolve(concepts(), name), text);
  };

  afterEach(() => {
    rmSync(concepts(), { recursive: true, force: true });
  });

  test('the frontmatter names the team, and every External section counts', () => {
    expect(teamOf(MAP)).toBe('T0ACME');
    expect(teamOf('# no frontmatter\n')).toBeUndefined();
    const map = { file: 'concepts/x.md', sections: parseSections(MAP) };
    expect(externalIn(map)).toEqual(['ext-acme', 'ext-globex', 'ext-initech', 'cust-umbrella']);
  });

  test("a workspace's map is the one that names its team, whatever the file is called; an unstamped one is no one's", () => {
    write('slack-channels-old-name.md', MAP);
    write('slack-channels.md', MAP.replace('slack_team: T0ACME\n', ''));
    expect(mapFor('T0ACME')?.file).toBe('concepts/slack-channels-old-name.md');
    expect(mapFor('T0GLOBEX')).toBeUndefined();
  });

  test('only channels the map lists by neither name nor id come back as unmapped, sorted', () => {
    const membership = [
      { id: 'C1', name: 'ext-umbrella' },
      { id: 'C2', name: 'ext-acme' },
      { id: 'C0TEAMID', name: 'team-ops' },
      { id: 'C3', name: 'announcements' }
    ];
    expect(unmappedChannels(membership, listedIn({ file: '', sections: parseSections(MAP) }))).toEqual([
      'announcements',
      'ext-umbrella'
    ]);
  });
});
