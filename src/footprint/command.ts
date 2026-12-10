/**
 * `footprint`: everything AgentLayer put on this machine and how each piece comes off, for a person (the default), the
 * PowerShell guide and tests (`--json`), or the bash guide (`--steps`). Read-only, and runs from any folder.
 */
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { ANSI, paint, rgbEscape, stripAnsi } from '@/shared/ansi';
import { DEFAULT_AGENT_COLORS } from '@/shared/persona';
import { tildifyHome } from '@/status/format';
import { gatherFootprint, type Footprint } from './gather';
import { GROUPS, type FootprintItem, type Group } from './items';

/** Separates the entries of a list inside one `--steps` field. */
export const LIST_SEPARATOR = '\x1f';

const field = (text: string): string => text.replace(/[\t\n\r]+/g, ' ');

const list = (items: readonly string[]): string => items.map(field).join(LIST_SEPARATOR);

/**
 * One record per line, tab-separated, its kind first: `homes` and `remaining` (paths), then one `item` per item:
 * id, group, home, area, title, why, removal kind, file, the commands or lines, the note, the alternative.
 */
export const stepsText = ({ homes, remaining, items }: Footprint): string =>
  [
    ['homes', list(homes)],
    ['remaining', list(remaining)],
    ...items.map(({ id, group, home, area, title, why, removal }) => [
      'item',
      field(id),
      group,
      field(home ?? ''),
      field(area),
      field(title),
      field(why),
      removal.kind,
      removal.kind === 'edit' ? field(removal.file) : '',
      list(removal.kind === 'edit' ? removal.lines : removal.commands),
      field('note' in removal ? (removal.note ?? '') : ''),
      field(removal.kind === 'edit' ? (removal.alternative ?? '') : '')
    ])
  ]
    .map((record) => record.join('\t'))
    .join('\n');

const SECTIONS: readonly { group: Exclude<Group, 'agent'>; title: string; line: string }[] = [
  { group: GROUPS.SHARED, title: 'Shared by every agent', line: 'These stay while any agent is left.' },
  {
    group: GROUPS.PASTED,
    title: 'Settings you pasted',
    line: 'From the notes the setup wrote. AgentLayer never edits these files; you remove the lines.'
  },
  { group: GROUPS.LEFTOVER, title: 'Left behind', line: 'From agents that are gone, or files nothing uses now.' }
];

/** Edit lines shown before the rest are counted; `--json` lists every one. */
const SHOWN_LINES = 6;
const AREA_WIDTH = 13;

const BRAND = rgbEscape(DEFAULT_AGENT_COLORS.primary);
const ACCENT = rgbEscape(DEFAULT_AGENT_COLORS.accent);

const wrap = (text: string, width: number): string[] =>
  text.split(' ').reduce<string[]>((lines, word) => {
    const last = lines.at(-1);
    return last !== undefined && last.length + 1 + word.length <= width
      ? [...lines.slice(0, -1), `${last} ${word}`]
      : [...lines, word];
  }, []);

/** A command as a person reads it: a quoted path under the home folder as `~/…`, still runnable as typed. */
const readable = (command: string): string =>
  // Only a path that stands as its own word: the shell expands no `~` after `--home=`.
  command.replace(/(^|\s)'(\/[^']*)'/g, (quoted, space: string, path: string) => {
    const short = tildifyHome(path);
    return short !== path && /^~[\w./@+-]*$/.test(short) ? `${space}${short}` : quoted;
  });

/** The action under an item: the verb in its own colour, then what to run or change, its notes wrapped to the width. */
const actionLines = (item: FootprintItem, width: number): string[] => {
  const { removal } = item;
  const verb = (word: string, color: string): string => paint(word.padEnd(6), color, ANSI.bold);
  const hang = ' '.repeat(6);
  const prose = (text: string | undefined): string[] =>
    text ? wrap(text, Math.max(width - hang.length, 30)).map((line) => `${hang}${paint(line, ANSI.dim)}`) : [];
  switch (removal.kind) {
    case 'command':
      return [
        ...removal.commands.map((command, index) => `${index === 0 ? verb('run', ACCENT) : hang}${readable(command)}`),
        ...prose(removal.note)
      ];
    case 'manual':
      return [
        ...removal.commands.map((command, index) => `${index === 0 ? verb('check', ANSI.cyan) : hang}${command}`),
        ...prose(removal.note)
      ];
    case 'edit': {
      const hidden = removal.lines.length - SHOWN_LINES;
      const shown = hidden > 1 ? removal.lines.slice(0, SHOWN_LINES) : removal.lines;
      return [
        `${verb('edit', ANSI.yellow)}${tildifyHome(removal.file)}`,
        ...shown.map((line) => `${hang}${paint('−', ANSI.red)} ${line}`),
        ...(hidden > 1 ? [`${hang}${paint(`… and ${hidden} more (footprint --json lists them all)`, ANSI.dim)}`] : []),
        ...prose(removal.note),
        ...prose(removal.alternative && `Or: ${removal.alternative}`)
      ];
    }
    case 'folder':
      return [`${verb('keep', BRAND)}Nothing to run. Delete the folder yourself only if you mean to.`];
  }
};

/** One item: its area in the left column (once per run of the same area), the rest hung to the right of it. */
const itemLines = (item: FootprintItem, previous: FootprintItem | undefined, width: number): string[] => {
  const area = previous?.area === item.area ? '' : item.area;
  const gutter = ' '.repeat(2 + AREA_WIDTH);
  const body = [
    paint(item.title.split(`${homedir()}/`).join('~/'), ANSI.bold),
    ...wrap(item.why, Math.max(width - gutter.length, 30)).map((line) => paint(line, ANSI.dim)),
    ...actionLines(item, width - gutter.length)
  ];
  return [
    ...body.map((line, index) =>
      index === 0 ? `  ${paint(area.padEnd(AREA_WIDTH), ACCENT)}${line}` : `${gutter}${line}`
    ),
    ''
  ];
};

const itemsLines = (items: FootprintItem[], width: number): string[] =>
  items.flatMap((item, index) => itemLines(item, items[index - 1], width));

/** A heading rule: the name in colour, a line to the width, and what sits at its right end. */
const heading = (title: string, right: string, width: number, color: string): string => {
  const fill = Math.max(width - title.length - right.length - 8, 3);
  return `  ${paint('━━', color)} ${paint(title, color, ANSI.bold)} ${paint('━'.repeat(fill), color)}${right ? `  ${paint(right, ANSI.dim)}` : ''}`;
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

export const footprintText = (
  footprint: Footprint,
  { version, color, width = 88 }: { version: string; color: boolean; width?: number }
): string => {
  const { homes, home, remaining, items } = footprint;
  const span = Math.min(Math.max(width, 64), 100);
  const inGroup = (group: Group): FootprintItem[] => items.filter((item) => item.group === group);
  const ofHome = (path: string): FootprintItem[] => inGroup(GROUPS.AGENT).filter((item) => item.home === path);
  const shown = home === undefined ? homes : [home];
  const others = items.filter((item) => item.group !== GROUPS.AGENT).length;
  const summary =
    items.length === 0
      ? 'Nothing of AgentLayer’s is on this machine.'
      : home === undefined
        ? `${plural(homes.length, 'agent')}, and ${plural(others, 'other thing')} AgentLayer added around them.`
        : remaining.length > 0
          ? `${basename(home)}, one of ${plural(homes.length, 'agent')}: what it alone added.`
          : `${basename(home)}, the last agent: what it added, and everything around it.`;
  const lines = [
    '',
    `  ${paint('AgentLayer', BRAND, ANSI.bold)} ${paint(version, ANSI.dim)}  ${paint('·', ANSI.dim)}  what it put on this machine`,
    `  ${summary} ${paint('This only lists: nothing is changed.', ANSI.dim)}`,
    '',
    ...shown.flatMap((path) => [
      heading(basename(path), tildifyHome(path), span, BRAND),
      `  ${paint(`Each of these goes when ${basename(path)} goes.`, ANSI.dim)}`,
      '',
      ...itemsLines(ofHome(path), span)
    ]),
    ...SECTIONS.flatMap(({ group, title, line }) => {
      const members = inGroup(group);
      return members.length === 0
        ? []
        : [
            heading(title, plural(members.length, 'item'), span, ACCENT),
            `  ${paint(line, ANSI.dim)}`,
            '',
            ...itemsLines(members, span)
          ];
    }),
    ...(home !== undefined && remaining.length > 0
      ? [
          `  ${paint('Still here:', ANSI.bold)} ${remaining.map((path) => basename(path)).join(', ')}. What the agents share stays until the last one goes.`,
          ''
        ]
      : []),
    ...wrap(
      'Tools you installed along the way (Bun, Node, your agent CLIs, apps) are yours to keep: other software may use them.',
      span - 2
    ).map((line) => `  ${paint(line, ANSI.dim)}`),
    ''
  ];
  const text = lines.map((line) => line.trimEnd()).join('\n');
  return color ? text : stripAnsi(text);
};

const USAGE = 'Usage: footprint [--home=PATH] [--json | --steps] [--id=ID]';

/**
 * `footprint …`: the CLI over the catalogue. Returns the process exit code.
 */
export const runFootprintCommand = (
  args: readonly string[],
  { version, color, width }: { version: string; color: boolean; width?: number }
): number => {
  const value = (name: string): string | undefined =>
    args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const known = ['--json', '--steps', '--home=', '--id='];
  if (args.some((arg) => !known.some((flag) => arg === flag || (flag.endsWith('=') && arg.startsWith(flag))))) {
    console.error(USAGE);
    return 1;
  }
  const footprint = gatherFootprint({ home: value('home'), id: value('id') });
  if (args.includes('--json')) {
    console.log(JSON.stringify(footprint, null, 2));
  } else if (args.includes('--steps')) {
    console.log(stepsText(footprint));
  } else {
    console.log(footprintText(footprint, { version, color, ...(width !== undefined && { width }) }));
  }
  return 0;
};
