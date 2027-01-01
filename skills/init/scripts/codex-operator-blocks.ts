import { isAbsolute, join } from 'node:path';
import { isRecord, stringsOf, valueAt } from '../../../src/shared/json-block';
import { expandTilde, fixedPrefix, isInside, resolvedPath } from '../../../src/shared/paths';
import { plainPath } from './wiring';

type Table = Record<string, unknown>;

/** Sites named in one sandbox list and one permission list, which Claude Code reads as one for shell commands. */
const sitesIn = (settings: Table, sandboxList: string, permissionList: string): string[] =>
  [
    ...stringsOf(valueAt(settings, 'sandbox', 'network', sandboxList)),
    ...stringsOf(valueAt(settings, 'permissions', permissionList)).flatMap(
      (rule) => /^WebFetch\(domain:([^)]+)\)$/.exec(rule)?.[1] ?? []
    )
  ].map((site) => site.trim().toLowerCase());

/** The sites a home's shell commands may reach: those the home allows, less any the home or the operator blocks. */
export const commandDomains = (home: Table, user: Table): Record<string, 'allow' | 'deny'> => {
  const denied = [home, user].flatMap((settings) => sitesIn(settings, 'deniedDomains', 'deny'));
  // Codex refuses a config that blocks `*`; one that allows nothing reaches nothing.
  if (denied.includes('*')) {
    return {};
  }
  return Object.fromEntries([
    ...sitesIn(home, 'allowedDomains', 'allow').map((site) => [site, 'allow'] as const),
    ...denied.map((site) => [site, 'deny'] as const)
  ]);
};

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

const STAGES = ['local', 'dev', 'development', 'preview', 'prod', 'production', 'qa', 'staging', 'test', 'testing', 'uat'];
const LOCAL_ENV = STAGES.filter((stage) => stage !== 'local').map((stage) => `.env.${stage}.local`);
/** The names behind each wildcard a home blocks. Private keys only: a certificate is public, and macOS keeps its own in `cert.pem`. */
const USUAL_NAMES: Record<string, string[]> = {
  '.env.*': [...STAGES.map((stage) => `.env.${stage}`), ...LOCAL_ENV],
  '.env.*.local': LOCAL_ENV,
  '*.env': STAGES.map((stage) => `${stage}.env`),
  '*.pem': ['key.pem', 'private.pem', 'private-key.pem', 'private_key.pem', 'privkey.pem', 'client-key.pem', 'server-key.pem'],
  '*.key': ['ca.key', 'client.key', 'private.key', 'server.key', 'ssl.key', 'tls.key']
};
const PLAIN_NAMES = new Set(['secrets', 'credentials', '.env', ...Object.values(USUAL_NAMES).flat()]);

/**
 * The same blocks, in the one form that leaves ordinary folders deletable on macOS. To stop a blocked file being moved
 * out from under its pattern, Codex there forbids deleting or renaming every folder the pattern could lie in: for a
 * `*.pem` at any depth every folder of the workspace, and for a path looked for from the disk's root every folder on the
 * disk. It spares only a single plain name looked for from that root, so a known name is written that way, and a wildcard
 * becomes its usual names plus itself at the top of each workspace folder. `holding` lists the patterns left as they were.
 */
export const deletableBlocks = (
  blocks: string[],
  workFolders: string[]
): { blocks: string[]; holding: string[] } => {
  const onTheWay = new Set(workFolders.flatMap((folder) => resolvedPath(folder).split('/')));
  const rewritten = blocks.map((glob) => {
    const path = glob.replace(/\/\*\*$/, '');
    const parts = /^\/?\*\*\/(.+)$/.exec(path)?.[1]?.split('/');
    if (!parts) {
      return { glob, as: [glob], isHolding: false };
    }
    const name = parts.at(-1) ?? '';
    const usual = parts.length === 1 && Object.hasOwn(USUAL_NAMES, name) ? USUAL_NAMES[name] : undefined;
    const names = usual ?? (PLAIN_NAMES.has(name) ? [name] : []);
    // A name on the way to the agent's own work would shut it out of that work.
    return names.length === 0 || names.some((each) => onTheWay.has(each))
      ? { glob, as: [glob], isHolding: true }
      : { glob, as: [...names.map((each) => `/**/${each}`), ...(usual ? [name] : [])], isHolding: false };
  });
  return {
    blocks: [...new Set(rewritten.flatMap(({ as }) => as))],
    holding: rewritten.filter(({ isHolding }) => isHolding).map(({ glob }) => glob)
  };
};
