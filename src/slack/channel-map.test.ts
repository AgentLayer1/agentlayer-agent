import { FOLDERS } from '@/config';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { externalIn, listedIn, parseSections, readMaps, teamOf, unmappedChannels, withTeam } from './channel-map';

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

  test('a heading used twice gathers both sections', () => {
    expect(parseSections('## External\n- sales\n\n## Team\n- eng\n\n## External\n- support\n').get('External')).toEqual([
      'sales',
      'support'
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

  test('the frontmatter names the team, quoted or with a comment, and every External section counts', () => {
    expect(teamOf(MAP)).toBe('T0ACME');
    expect(teamOf('---\nslack_team: "T0ACME" # set by hand\n---\n')).toBe('T0ACME');
    expect(teamOf('# no frontmatter\n')).toBeUndefined();
    expect(teamOf('---\n---\n## External\n')).toBeUndefined();
    expect(externalIn(parseSections(MAP))).toEqual(['ext-acme', 'ext-globex', 'ext-initech', 'cust-umbrella']);
  });

  test('stamping adds the team to the header, an empty one included, and leaves the rest byte for byte', () => {
    expect(withTeam('---\ntitle: x\n---\n## External\n- a $& b\n', 'T0ACME')).toBe(
      '---\ntitle: x\nslack_team: T0ACME\n---\n## External\n- a $& b\n'
    );
    expect(withTeam('---\n---\n## External\n', 'T0ACME')).toBe('---\nslack_team: T0ACME\n---\n## External\n');
    expect(withTeam('## External\n', 'T0ACME')).toBe('---\nslack_team: T0ACME\n---\n\n## External\n');
  });

  test("a workspace's map is the one that names its team, whatever follows slack-channels; an unstamped one is no one's", () => {
    write('slack-channels-old-name.md', MAP);
    write('slack-channels.md', MAP.replace('slack_team: T0ACME\n', '').replace('ext-acme', 'not-acme'));
    const { maps, unreadable } = readMaps();
    expect(listedIn(maps.get('T0ACME') ?? new Map()).has('ext-acme')).toBe(true);
    expect([...maps.keys()]).toEqual(['T0ACME']);
    expect(unreadable).toEqual([]);
  });

  test('only channels the map lists by neither name nor id come back as unmapped, sorted', () => {
    const membership = [
      { id: 'C1', name: 'ext-umbrella' },
      { id: 'C2', name: 'ext-acme' },
      { id: 'C0TEAMID', name: 'team-ops' },
      { id: 'C3', name: 'announcements' }
    ];
    expect(unmappedChannels(membership, listedIn(parseSections(MAP)))).toEqual([
      'announcements',
      'ext-umbrella'
    ]);
  });
});
