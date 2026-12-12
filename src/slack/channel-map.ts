/**
 * The operator's channel maps, one per workspace: `<knowledge>/concepts/slack-channels*.md`, each naming its workspace
 * in `slack_team: <team id>` frontmatter. The file name is only a label, so a renamed workspace keeps its map. Read
 * here to scan a workspace's External channels and to flag channels joined since the map was last edited; written by
 * code only once, when the 1.4.0 upgrade stamps a home's first map.
 */
import { FOLDERS } from '@/config';
import { listMarkdown, readText } from '@/shared/text';
import { resolve } from 'node:path';

const BULLET = /^\s*[-*]\s+`?#?([A-Za-z0-9][\w.-]*)`?/;
const MAP_FILE = /^slack-channels.*\.md$/;
const TEAM = /^slack_team:\s*['"]?(T[A-Z0-9]+)['"]?\s*(?:#.*)?$/m;
// Whole lines up to the closing delimiter, so an empty header (`---\n---`) is a header too.
const FRONTMATTER = /^---\n((?:.*\n)*?)---(?:\n|$)/;

/** A map: each `##` section's channel names and ids, in file order. */
export type ChannelMap = Map<string, string[]>;

/**
 * Every channel name or id listed under each `##` section, a heading used twice gathering both; prose bullets above
 * the first section don't count.
 */
export const parseSections = (markdown: string): ChannelMap =>
  markdown
    .split(/^## /m)
    .slice(1)
    .reduce<ChannelMap>((map, chunk) => {
      const [heading = '', ...lines] = chunk.split('\n');
      const section = heading.trim();
      return map.set(section, [...(map.get(section) ?? []), ...lines.flatMap((line) => BULLET.exec(line)?.slice(1, 2) ?? [])]);
    }, new Map());

/** The team a map (LF text) names in its frontmatter, or undefined when it names none. */
export const teamOf = (markdown: string): string | undefined => {
  const front = FRONTMATTER.exec(markdown)?.[1];
  return front ? TEAM.exec(front)?.[1] : undefined;
};

/** The map (LF text) naming `team` in its frontmatter, which is added when it has none; the rest stays byte for byte. */
export const withTeam = (markdown: string, team: string): string => {
  const front = FRONTMATTER.exec(markdown);
  return front
    ? `---\n${front[1]}slack_team: ${team}\n---\n${markdown.slice(front[0].length)}`
    : `---\nslack_team: ${team}\n---\n\n${markdown}`;
};

export const listedIn = (map: ChannelMap): Set<string> => new Set([...map.values()].flat());

/** The channels under every section whose name starts with External: the ones shared with another organization. */
export const externalIn = (map: ChannelMap): string[] => [
  ...new Set([...map].flatMap(([section, names]) => (/^external\b/i.test(section) ? names : [])))
];

/** Every map that names its team, read once, and the map files that couldn't be read. */
export const readMaps = (): { maps: Map<string, ChannelMap>; unreadable: string[] } => {
  const dir = FOLDERS.CONCEPTS;
  const read = listMarkdown(dir, (name) => !MAP_FILE.test(name)).map((name) => {
    try {
      return { name, text: readText(resolve(dir, name)) };
    } catch {
      return { name };
    }
  });
  return {
    maps: new Map(
      read.flatMap(({ text }) => {
        const team = text === undefined ? undefined : teamOf(text);
        return text !== undefined && team ? [[team, parseSections(text)] as const] : [];
      })
    ),
    unreadable: read.flatMap(({ name, text }) => (text === undefined ? [`concepts/${name}`] : []))
  };
};

export const unmappedChannels = (
  membership: ReadonlyArray<{ id: string; name: string }>,
  listed: ReadonlySet<string>
): string[] =>
  membership
    .filter((channel) => !listed.has(channel.name) && !listed.has(channel.id))
    .map((channel) => channel.name)
    .sort((left, right) => left.localeCompare(right));
