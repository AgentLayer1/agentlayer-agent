import type { GitignoreChange } from '../../../src/home/gitignore';
import { isRecord, stringsOf, valueAt } from '../../../src/shared/json-block';
import { TRAFFIC_KILL, type BaselineGap } from './claude-baseline';

type Json = Record<string, unknown>;

const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const NAMED_AT_MOST = 12;

interface Leaf {
  path: string[];
  value: unknown;
}

/** Every single value in nested settings; lists are told apart by what they do. */
const leavesOf = (settings: Json, path: string[] = []): Leaf[] =>
  Object.entries(settings).flatMap(([key, value]) =>
    Array.isArray(value) ? [] : isRecord(value) ? leavesOf(value, [...path, key]) : [{ path: [...path, key], value }]
  );

/** What the operator's own settings hold for a value; one context window for every model answers for each. */
const theirsFor = (user: Json, path: string[]): unknown =>
  valueAt(user, ...path) ?? (path.at(-1) === 'autoCompactWindow' ? user.autoCompactWindow : undefined);

const list = (entries: string[]): string => entries.join(', ');
const listed = (entries: string[], unit: string): string =>
  entries.length > NAMED_AT_MOST ? `${entries.length} ${unit}` : list(entries);

/** What writing the baseline does to a home, a line each for the operator, with the way back where there is one. */
export const describeChanges = (gap: BaselineGap, user: Json, gitignore: GitignoreChange): string[] => {
  const added = (...path: string[]): string[] => stringsOf(valueAt(gap.fill, ...path));
  const newToThem = (...path: string[]): string[] => {
    const theirs = new Set(stringsOf(valueAt(user, ...path)));
    return added(...path).filter((entry) => !theirs.has(entry));
  };
  const when = (entries: unknown[], text: string): string[] => (entries.length > 0 ? [text] : []);
  const setting = ({ path, value }: Leaf): string => `${path.join('.')} = ${JSON.stringify(value)}`;

  const leaves = leavesOf(gap.fill).map((leaf) => ({ ...leaf, theirs: theirsFor(user, leaf.path) }));
  const over = leaves.filter(({ value, theirs }) => theirs !== undefined && theirs !== value);
  const plain = leaves.filter((leaf) => !over.includes(leaf));
  const [blocks, newBlocks] = [added('permissions', 'deny'), newToThem('permissions', 'deny')];
  const reached = [...newToThem('sandbox', 'network', 'allowedDomains'), ...newToThem('sandbox', 'filesystem', 'allowWrite')];
  const ignored = [...gitignore.rewritten, ...gitignore.added];
  return [
    ...over.map(
      (leaf) =>
        `Sets ${setting(leaf)} in this home, over your own ${JSON.stringify(leaf.theirs)}. To keep yours, set it in ${LOCAL}.`
    ),
    ...when(
      blocks,
      `Blocks ${listed(blocks, 'commands and paths')}${newBlocks.length < blocks.length ? ` (${newBlocks.length > 0 ? `new to you: ${listed(newBlocks, 'of them')}` : 'all in your own settings too'})` : ''}. To lift one, move it to permissions.ask or allow in ${SHARED}; a deleted one comes back.`
    ),
    ...when(
      reached,
      `Lets sandboxed commands reach ${list(reached)}. A site deleted from ${SHARED} stays out, but for PyPI's two, which uv needs.`
    ),
    ...when(added('permissions', 'ask'), `Asks you before ${listed(added('permissions', 'ask'), 'actions')}.`),
    ...when(added('permissions', 'allow'), `Allows without asking ${listed(added('permissions', 'allow'), 'actions')}.`),
    ...when(plain, `Sets ${list(plain.map(setting))}.`),
    ...(valueAt(gap.fill, 'sandbox', 'enabled') === true && process.platform !== 'darwin'
      ? ['The sandbox needs bubblewrap and socat here; without them Claude Code only warns.']
      : []),
    ...gap.retiredGrants.map(
      ({ file, list: name, entry, replacement }) =>
        `Renames ${entry} to ${list(replacement)} in permissions.${name} of .claude/${file}.`
    ),
    ...gap.remove
      .filter(({ env }) => valueAt(gap.fill, 'env', env) === undefined)
      .map(({ file, env }) => `Removes env.${env} from .claude/${file}, which an earlier release set.`),
    ...(gap.statusLine
      ? [`Points the status line in .claude/${gap.statusLine.file} at this plugin; it shows on relaunch.`]
      : []),
    ...(gitignore.created ? ['Creates .gitignore.'] : when(ignored, `Updates ${ignored.length} rules in .gitignore.`))
  ];
};

/** What only the operator can fix, in their own settings file. */
export const describeManual = (path: string, user: Json, problem: string | undefined): string[] => [
  ...(problem
    ? [`${problem}. Until you fix it, its rules protect nothing in any project, and this home was not compared with it.`]
    : []),
  ...(valueAt(user, 'env', TRAFFIC_KILL) === undefined
    ? []
    : [
        `${path} sets ${TRAFFIC_KILL} for every project, which hides /design, artifacts and Remote Control. Delete that line.`
      ])
];
