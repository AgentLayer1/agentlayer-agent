import { isAbsolute, join } from 'node:path';
import { isRecord, valueAt } from '../../../src/shared/json-block';
import { expandTilde, fixedPrefix, isInside, resolvedPath } from '../../../src/shared/paths';
import { plainPath } from './wiring';

type Table = Record<string, unknown>;

/** A rule's path in one spelling. One that starts with `..` is relative to where a session starts, which is the home. */
export const spelledIn =
  (home: string) =>
  (glob: string): string => {
    const path = plainPath(expandTilde(glob));
    return path.split('/')[0] === '..' ? join(home, path) : path;
  };

/** The paths a Codex config's own profile blocks, those of the profiles it extends included, the nearer one winning. */
export const profileDenies = (config: Table, spelled: (glob: string) => string): string[] => {
  const rulesOf = (name: unknown, under: string[] = []): Table => {
    const profile = typeof name === 'string' && !under.includes(name) ? valueAt(config, 'permissions', name) : undefined;
    if (!isRecord(profile)) {
      return {};
    }
    const files = isRecord(profile.filesystem) ? profile.filesystem : {};
    // A folder can carry a table of its own, whose paths start from it.
    const own = Object.entries(files).flatMap(([folder, access]) =>
      Object.entries(isRecord(access) ? access : { '.': access }).map(([glob, inner]) => [
        spelled(folder === ':workspace_roots' ? glob : `${folder}/${glob}`),
        inner
      ])
    );
    return { ...rulesOf(profile.extends, [...under, String(name)]), ...Object.fromEntries(own) };
  };
  return Object.entries(rulesOf(config.default_permissions))
    .filter(([, access]) => access === 'deny' || access === 'none')
    .map(([glob]) => glob);
};

/**
 * Which of the operator's own blocks a home carries: each that lies wholly apart from the folders the agent works in,
 * judged by its path up to the first wildcard, so no reading Codex gives a path can shut the agent out of its work.
 */
export const carriedBlocks = (
  blocks: string[],
  { held, safe, workFolders }: { held: string[]; safe: string[]; workFolders: string[] }
): { carried: string[]; leftOut: string[] } => {
  const folders = workFolders.map(resolvedPath);
  const apart = (glob: string): boolean => {
    const fixed = resolvedPath(fixedPrefix(glob) || '/');
    return isAbsolute(glob) && !folders.some((folder) => isInside(fixed, folder) || isInside(folder, fixed));
  };
  const open = [...new Set(blocks)].filter((glob) => !held.includes(glob) && !held.includes(`**/${glob}`));
  const carries = (glob: string): boolean => safe.includes(glob) || apart(glob);
  return { carried: open.filter(carries), leftOut: open.filter((glob) => !carries(glob)) };
};
