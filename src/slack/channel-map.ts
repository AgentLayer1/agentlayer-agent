/**
 * The operator's channel maps, one per workspace: `<knowledge>/concepts/slack-channels*.md`, each naming its workspace
 * in `slack_team: <team id>` frontmatter. The file name is only a label, so a renamed workspace keeps its map. Read
 * here to scan a workspace's External channels and to flag channels joined since the map was last edited; never
 * written by code.
 */
import { FOLDERS } from '@/config';
import { listMarkdown, readText } from '@/shared/text';
import { resolve } from 'node:path';

const BULLET = /^\s*[-*]\s+`?#?([A-Za-z0-9][\w.-]*)`?/;
const MAP_FILE = /^slack-channels.*\.md$/;
const TEAM = /^slack_team:\s*['"]?(T[A-Z0-9]+)['"]?\s*$/m;
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

/** A map: each `##` section's channel names and ids, in file order. */
export type ChannelMap = Map<string, string[]>;

/** Every channel name or id listed under each `##` section; prose bullets above the first section don't count. */
export const parseSections = (markdown: string): ChannelMap =>
  new Map(
    markdown
      .split(/^## /m)
      .slice(1)
      .map((chunk) => {
        const [heading = '', ...lines] = chunk.split('\n');
        return [heading.trim(), lines.flatMap((line) => BULLET.exec(line)?.slice(1, 2) ?? [])] as const;
      })
  );

/** The team a map (LF text) names in its frontmatter, or undefined when it names none. */
export const teamOf = (markdown: string): string | undefined => {
  const front = FRONTMATTER.exec(markdown)?.[1];
  return front ? TEAM.exec(front)?.[1] : undefined;
};

/** The map (LF text) naming `team` in its frontmatter, which is added when it has none. */
export const withTeam = (markdown: string, team: string): string => {
  const front = FRONTMATTER.exec(markdown);
  return front
    ? markdown.replace(front[0], `---\n${front[1]}\nslack_team: ${team}\n---\n`)
    : `---\nslack_team: ${team}\n---\n\n${markdown}`;
};

export const listedIn = (map: ChannelMap): Set<string> => new Set([...map.values()].flat());

/** The channels under every section whose name starts with External: the ones shared with another organization. */
export const externalIn = (map: ChannelMap): string[] => [
  ...new Set([...map].flatMap(([section, names]) => (/^external\b/i.test(section) ? names : [])))
];

/** The map that names `team`, or undefined when no map does yet. */
export const mapFor = (team: string): ChannelMap | undefined => {
  const dir = FOLDERS.CONCEPTS;
  const text = listMarkdown(dir, (name) => !MAP_FILE.test(name))
    .map((name) => readText(resolve(dir, name)))
    .find((each) => teamOf(each) === team);
  return text === undefined ? undefined : parseSections(text);
};

export const unmappedChannels = (
  membership: ReadonlyArray<{ id: string; name: string }>,
  listed: ReadonlySet<string>
): string[] =>
  membership
    .filter((channel) => !listed.has(channel.name) && !listed.has(channel.id))
    .map((channel) => channel.name)
    .sort((left, right) => left.localeCompare(right));
