/**
 * `footprint`: everything AgentLayer put on this machine and how each piece comes off, for a person (an overview, or
 * every command with --detail), the PowerShell guide and tests (`--json`), or the bash guide (`--steps`). Read-only,
 * and runs from any folder.
 */
import { flagOf } from '@/shared/utils';
import { gatherFootprint, type Footprint } from './gather';
import { footprintDetailText, footprintText, type RenderOptions } from './render';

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
    ...items.map(({ id, group, home, area, title, why, path, removal }) => [
      'item',
      field(id),
      group,
      field(home ?? ''),
      field(area),
      field(title),
      field(why),
      removal.kind,
      removal.kind === 'edit' ? field(path) : '',
      list(removal.kind === 'edit' ? removal.lines : removal.commands),
      field('note' in removal ? (removal.note ?? '') : ''),
      field(removal.kind === 'edit' ? (removal.alternative ?? '') : '')
    ])
  ]
    .map((record) => record.join('\t'))
    .join('\n');

const USAGE = 'Usage: footprint [--home=PATH] [--detail | --json | --steps] [--no-banner] [--id=ID]';

/**
 * `footprint …`: the CLI over the catalogue. Returns the process exit code.
 */
export const runFootprintCommand = (args: readonly string[], options: RenderOptions): number => {
  const known = ['--json', '--steps', '--detail', '--no-banner', '--home=', '--id='];
  if (args.some((arg) => !known.some((flag) => arg === flag || (flag.endsWith('=') && arg.startsWith(flag))))) {
    console.error(USAGE);
    return 1;
  }
  const read = (): Footprint | string => {
    try {
      return gatherFootprint({ home: flagOf(args, 'home'), id: flagOf(args, 'id') });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const footprint = read();
  if (typeof footprint === 'string') {
    console.error(`${footprint}\nFix or restore that file, then run this again: until then nothing can be checked.`);
    return 1;
  }
  const view = { ...options, banner: !args.includes('--no-banner') };
  const output = args.includes('--json')
    ? JSON.stringify(footprint, null, 2)
    : args.includes('--steps')
      ? stepsText(footprint)
      : args.includes('--detail')
        ? footprintDetailText(footprint, view)
        : footprintText(footprint, view);
  console.log(output);
  return 0;
};
