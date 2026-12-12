/**
 * The operator's channel maps, one per workspace: `<knowledge>/concepts/slack-channels-<domain>.md`, each naming its
 * workspace in `slack_team: <team id>` frontmatter. The file name is only a label, so a renamed workspace keeps its
 * map. Read here to scan a workspace's External channels and to flag channels joined since the map was last edited;
 * never written by code.
 */
import { FOLDERS } from '@/config';
import { readText } from '@/shared/text';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const BULLET = /^\s*[-*]\s+`?#?([A-Za-z0-9][\w.-]*)`?/;
const MAP_FILE = /^slack-channels.*\.md$/;
const TEAM = /^slack_team:\s*['"]?(T[A-Z0-9]+)['"]?\s*$/m;

export interface ChannelMap {
  /** The map's file, relative to the home's knowledge folder. */
  file: string;
  /** Each `##` section's channel names and ids, in file order. */
  sections: Map<string, string[]>;
}

/** Every channel name or id listed under each `##` section; prose bullets above the first section don't count. */
export const parseSections = (markdown: string): Map<string, string[]> =>
  new Map(
    markdown
      .split(/^## /m)
      .slice(1)
      .map((chunk) => {
        const [heading = '', ...lines] = chunk.split('\n');
        return [heading.trim(), lines.flatMap((line) => BULLET.exec(line)?.slice(1, 2) ?? [])] as const;
      })
  );

/** The team a map names in its frontmatter, or undefined when it names none. */
export const teamOf = (markdown: string): string | undefined => {
  const front = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1];
  return front ? TEAM.exec(front)?.[1] : undefined;
};

export const listedIn = (map: ChannelMap): Set<string> => new Set([...map.sections.values()].flat());

/** The channels under every section whose name starts with External: the ones shared with another organization. */
export const externalIn = (map: ChannelMap): string[] => [
  ...new Set([...map.sections].flatMap(([section, names]) => (/^external\b/i.test(section) ? names : [])))
];

/** The map that names `team`, or undefined when no map does yet. */
export const mapFor = (team: string): ChannelMap | undefined => {
  const dir = FOLDERS.CONCEPTS;
  const found = (existsSync(dir) ? readdirSync(dir) : [])
    .filter((name) => MAP_FILE.test(name))
    .sort()
    .map((name) => ({ name, text: readText(resolve(dir, name)) }))
    .find(({ text }) => teamOf(text) === team);
  return found ? { file: `concepts/${found.name}`, sections: parseSections(found.text) } : undefined;
};

export const unmappedChannels = (
  membership: ReadonlyArray<{ id: string; name: string }>,
  listed: ReadonlySet<string>
): string[] =>
  membership
    .filter((channel) => !listed.has(channel.name) && !listed.has(channel.id))
    .map((channel) => channel.name)
    .sort((left, right) => left.localeCompare(right));
