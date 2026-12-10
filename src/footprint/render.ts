/**
 * The footprint for a person at a terminal: an overview (the banner, a count per group, and one table per agent and
 * group, a row per item) and, with --detail, every command and line to delete.
 */
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { ANSI, paint, rgbEscape, stripAnsi } from '@/shared/ansi';
import {
  BANNER_LINES,
  bannerTag,
  DEFAULT_AGENT_COLORS,
  DEFAULT_AGENT_EMOJI,
  DEFAULT_AGENT_NAME
} from '@/shared/persona';
import { wrap } from '@/shared/text';
import { countOf } from '@/shared/utils';
import { tildifyHome, truncate } from '@/status/format';
import type { Footprint } from './gather';
import { GROUPS, type FootprintItem, type Group } from './items';

export interface RenderOptions {
  version: string;
  color: boolean;
  width?: number;
  /** How a reader runs footprint here, for the line that points at --detail. */
  command?: string;
  /** False where a header above already drew the wordmark and said nothing is changed: the setup guide's. */
  banner?: boolean;
}

const BRAND = rgbEscape(DEFAULT_AGENT_COLORS.primary);
const ACCENT = rgbEscape(DEFAULT_AGENT_COLORS.accent);

const SECTIONS: readonly { group: Exclude<Group, 'agent'>; title: string; line: string }[] = [
  { group: GROUPS.SHARED, title: 'Shared by every agent', line: 'These stay while any agent is left.' },
  {
    group: GROUPS.PASTED,
    title: 'Settings you pasted',
    line: 'The setup recommended them and you pasted them. AgentLayer never edits these files.'
  },
  { group: GROUPS.LEFTOVER, title: 'Left behind', line: 'From agents that are gone, or files nothing uses now.' },
  { group: GROUPS.PLUGIN, title: 'The plugin itself', line: 'This list runs from it, so it comes off last.' }
];

const shortPaths = (text: string): string => text.split(`${homedir()}/`).join('~/');

/** Exactly `width` columns: padded, or cut with an ellipsis. */
const fit = (text: string, width: number): string => truncate(text, width).padEnd(width);

/** The width a view draws to: the terminal's, kept between a readable minimum and a comfortable maximum. */
const spanOf = ({ width }: RenderOptions): number => Math.min(Math.max(width ?? 120, 72), 120);

/** The session banner and its tag, as the setup guide draws them, set flush with the text beneath. */
const banner = (): string[] => [
  ...BANNER_LINES.map((line) => `  ${paint(line.trim(), ANSI.bold, BRAND)}`),
  `  ${paint(bannerTag(DEFAULT_AGENT_NAME, DEFAULT_AGENT_EMOJI), ANSI.bold, ACCENT)}`,
  ''
];

interface Cell {
  text: string;
  color?: string;
}

/** How an item comes off, in a few words for the table, coloured by what the reader does. */
const howItGoes = ({ removal }: FootprintItem): Cell => {
  switch (removal.kind) {
    case 'command':
      return {
        text: `run ${removal.commands.length === 1 ? 'a command' : countOf(removal.commands.length, 'command')}`,
        color: ACCENT
      };
    case 'edit':
      return { text: `edit ${countOf(removal.lines.length, 'line')}`, color: ANSI.yellow };
    case 'manual':
      return { text: 'check in Xcode', color: ANSI.cyan };
    case 'folder':
      return { text: 'yours to keep', color: BRAND };
  }
};

/**
 * A boxed table that fits the width: every column as wide as its longest cell, except `flex`, which takes the room
 * left and cuts what doesn't fit.
 */
const grid = (heads: string[], rows: Cell[][], span: number, flex: number): string[] => {
  const natural = heads.map((head, column) =>
    Math.max(head.length, ...rows.map((row) => row[column]?.text.length ?? 0))
  );
  const others = natural.reduce((sum, width, column) => (column === flex ? sum : sum + width), 0);
  // Two spaces of indent, and a bar with a space each side of every cell.
  const room = span - 2 - (3 * heads.length + 1) - others;
  const widths = natural.map((width, column) => (column === flex ? Math.max(Math.min(width, room), 12) : width));
  const rule = (left: string, joint: string, right: string): string =>
    `  ${paint(`${left}${widths.map((width) => '─'.repeat(width + 2)).join(joint)}${right}`, ANSI.dim)}`;
  const bar = paint('│', ANSI.dim);
  const line = (cells: Cell[]): string =>
    `  ${bar} ${cells
      .map((cell, column) => {
        const text = fit(cell.text, widths[column] ?? 0);
        return cell.color ? paint(text, cell.color) : text;
      })
      .join(` ${bar} `)} ${bar}`;
  return [
    rule('┌', '┬', '┐'),
    line(heads.map((head) => ({ text: head, color: ANSI.bold }))),
    rule('├', '┼', '┤'),
    ...rows.map(line),
    rule('└', '┴', '┘')
  ];
};

/** An area named once for the rows under it. */
const areas = (items: { area: string }[]): string[] =>
  items.map((item, index) => (items[index - 1]?.area === item.area ? '' : item.area));

/** A group's items: what holds each, what it is, and how it goes. */
const groupTable = (items: FootprintItem[], span: number): string[] => {
  const held = areas(items);
  return grid(
    ['Held by', 'What', 'To remove'],
    items.map((item, index) => [
      { text: held[index] ?? '', color: ACCENT },
      { text: shortPaths(item.title) },
      howItGoes(item)
    ]),
    span,
    1
  );
};

/** The agents side by side: one row per kind of item, a tick under each agent that has it. */
const agentsTable = (homes: string[], items: FootprintItem[], span: number): string[] => {
  const kinds = items.filter(
    (item, index) => items.findIndex((other) => other.area === item.area && other.title === item.title) === index
  );
  const held = areas(kinds);
  const names = homes.map((home) => basename(home));
  // Under the middle of the agent's name.
  const tick = (name: string, has: boolean): Cell => ({
    text: `${' '.repeat(Math.floor((name.length - 1) / 2))}${has ? '✓' : '·'}`,
    color: has ? ACCENT : ANSI.dim
  });
  return grid(
    ['Held by', 'What', ...names, 'To remove'],
    kinds.map((kind, index) => [
      { text: held[index] ?? '', color: ACCENT },
      { text: kind.title },
      ...homes.map((home, column) =>
        tick(
          names[column] ?? '',
          items.some((item) => item.home === home && item.area === kind.area && item.title === kind.title)
        )
      ),
      howItGoes(kind)
    ]),
    span,
    1
  );
};

/** A section's name in colour, what's true of everything in it, and the thing it's about on the right. */
const sectionHead = (title: string, line: string, right: string, color: string): string[] => [
  `  ${paint(title, color, ANSI.bold)}${right ? `   ${paint(right, ANSI.dim)}` : ''}`,
  `  ${paint(line, ANSI.dim)}`
];

interface Section {
  title: string;
  line: string;
  right: string;
  color: string;
  items: FootprintItem[];
}

/** The agents shown: every one, or the one asked about. */
const shownHomes = ({ homes, home }: Footprint): string[] => (home === undefined ? homes : [home]);

/** One section per agent shown, for the detail view. */
const agentSections = (footprint: Footprint): Section[] =>
  shownHomes(footprint).map((path) => ({
    title: basename(path),
    line: `Goes when ${basename(path)} goes.`,
    right: tildifyHome(path),
    color: BRAND,
    items: footprint.items.filter((item) => item.group === GROUPS.AGENT && item.home === path)
  }));

/** What the agents share, the settings pasted, and what was left behind: each group that has items. */
const groupSections = ({ items }: Footprint): Section[] =>
  SECTIONS.map(({ group, title, line }) => ({
    title,
    line,
    right: '',
    color: ACCENT,
    items: items.filter((item) => item.group === group)
  }));

const withItems = (sections: Section[]): Section[] => sections.filter((section) => section.items.length > 0);

const counts = ({ homes, home, items }: Footprint): string => {
  const of = (group: Group): number => items.filter((item) => item.group === group).length;
  const parts = [
    home === undefined ? countOf(homes.length, 'agent') : `${basename(home)}, 1 of ${countOf(homes.length, 'agent')}`,
    ...(of(GROUPS.SHARED) + of(GROUPS.PLUGIN) ? [`${of(GROUPS.SHARED) + of(GROUPS.PLUGIN)} shared`] : []),
    ...(of(GROUPS.PASTED) ? [countOf(of(GROUPS.PASTED), 'pasted setting')] : []),
    ...(of(GROUPS.LEFTOVER) ? [`${of(GROUPS.LEFTOVER)} left behind`] : [])
  ];
  return parts.map((part) => `${paint('●', BRAND)} ${part}`).join('   ');
};

// The setup guide's header has its own spacing and says nothing is changed, so without the banner the view opens on
// its title.
const head = (footprint: Footprint, { version, banner: drawn = true }: RenderOptions): string[] => [
  ...(drawn ? ['', ...banner()] : []),
  `  ${paint('What AgentLayer put on this machine', ANSI.bold)}  ${paint(`· ${version}`, ANSI.dim)}`,
  '',
  `  ${counts(footprint)}`,
  ...(drawn ? [`  ${paint('This only lists. Nothing is changed.', ANSI.dim)}`] : [])
];

const tail = ({ home, remaining }: Footprint, span: number, next: string[]): string[] => [
  ...(home !== undefined && remaining.length > 0
    ? [
        '',
        `  ${paint('Still here:', ANSI.bold)} ${remaining.map((path) => basename(path)).join(', ')}. What the agents share stays until the last one goes.`
      ]
    : []),
  '',
  ...next,
  ...wrap(
    'Tools you installed along the way (Bun, Node, your agent CLIs, apps) are yours to keep: other software may use them.',
    span - 2
  ).map((line) => `  ${paint(line, ANSI.dim)}`),
  ''
];

const finish = (lines: string[], color: boolean): string =>
  lines
    .map((line) => (color ? line : stripAnsi(line)))
    .map((line) => line.trimEnd())
    .join('\n');

/** The overview: what's here, grouped, one row per item. */
export const footprintText = (footprint: Footprint, options: RenderOptions): string => {
  const span = spanOf(options);
  const command = options.command ?? 'footprint';
  const { items } = footprint;
  const shown = shownHomes(footprint);
  const own = items.filter((item) => item.group === GROUPS.AGENT);
  const only = shown.length === 1 ? shown[0] : undefined;
  const next = [
    `  ${paint('Every command and line', ANSI.bold)}   ${command} --detail`,
    `  ${paint('Remove it step by step', ANSI.bold)}   the setup guide, with --uninstall`,
    ''
  ];
  return finish(
    [
      ...head(footprint, options),
      ...(own.length > 0
        ? [
            '',
            ...(only
              ? sectionHead(`${basename(only)}’s own`, `Goes when ${basename(only)} goes.`, tildifyHome(only), BRAND)
              : sectionHead(
                  'Each agent’s own',
                  'A tick for each agent that has it. Removing one agent removes only its own.',
                  '',
                  BRAND
                )),
            ...agentsTable(shown, own, span)
          ]
        : []),
      ...withItems(groupSections(footprint)).flatMap((section) => [
        '',
        ...sectionHead(section.title, section.line, '', ACCENT),
        ...groupTable(section.items, span)
      ]),
      ...(items.length === 0 ? ['', '  Nothing of AgentLayer’s is on this machine.'] : []),
      ...tail(footprint, span, items.length === 0 ? [] : next)
    ],
    options.color
  );
};

/** What to run or change for one item, its prose wrapped under the verb and the lines to delete hung beside it. */
const detailLines = (item: FootprintItem, width: number): string[] => {
  const { removal } = item;
  const hang = ' '.repeat(8);
  const verb = (word: string, color: string): string => `  ${paint(word.padEnd(6), color, ANSI.bold)}`;
  const prose = (text: string | undefined): string[] =>
    text ? wrap(shortPaths(text), width - hang.length).map((line) => `${hang}${paint(line, ANSI.dim)}`) : [];
  const hung = (text: string, first: string): string[] =>
    wrap(text, width - hang.length - 2).map((line, index) => `${index === 0 ? first : `${hang}  `}${line}`);
  switch (removal.kind) {
    case 'command':
      return [
        ...removal.commands.map((command, index) => `${index === 0 ? verb('run', ACCENT) : hang}${readable(command)}`),
        ...prose(removal.note)
      ];
    case 'manual':
      return [`${verb('check', ANSI.cyan)}${removal.commands.join(' && ')}`, ...prose(removal.note)];
    case 'edit':
      return [
        `${verb('edit', ANSI.yellow)}${tildifyHome(item.path)}`,
        ...removal.lines.flatMap((line) => hung(line, `${hang}${paint('−', ANSI.red)} `)),
        ...prose(removal.note),
        ...prose(removal.alternative && `Or: ${removal.alternative}`)
      ];
    case 'folder':
      return [`${verb('keep', BRAND)}Your files. Delete the folder yourself only if you mean to.`];
  }
};

/** A command as a person reads it: a quoted path under the home folder as `~/…`, still runnable as typed. */
const readable = (command: string): string =>
  // Only a path that stands as its own word: the shell expands no `~` after `--home=`.
  command.replace(/(^|\s)'(\/[^']*)'/g, (quoted, space: string, path: string) => {
    const short = tildifyHome(path);
    return short !== path && /^~[\w./@+-]*$/.test(short) ? `${space}${short}` : quoted;
  });

/** Every item with what holds it, why it's there, and exactly how it comes off. */
export const footprintDetailText = (footprint: Footprint, options: RenderOptions): string => {
  const span = spanOf(options);
  return finish(
    [
      ...head(footprint, options),
      ...withItems([...agentSections(footprint), ...groupSections(footprint)]).flatMap((section) => [
        '',
        ...sectionHead(section.title, section.line, section.right, section.color),
        ...section.items.flatMap((item) => [
          '',
          `  ${paint(item.area, ACCENT)}  ${paint(shortPaths(item.title), ANSI.bold)}`,
          ...wrap(item.why, span - 4).map((line) => `  ${paint(line, ANSI.dim)}`),
          ...detailLines(item, span)
        ])
      ]),
      ...tail(footprint, span, [])
    ],
    options.color
  );
};
