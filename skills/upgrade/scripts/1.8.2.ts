#!/usr/bin/env bun
/**
 * Upgrade migration for v1.8.2: `knowledge/`, `projects/` and `reports/` always sit in the home. A folder the operator kept
 * elsewhere is copied in, and the manual, the bridge and the settings name the one in the home from then on.
 *
 * Its path is in `AGENT_KNOWLEDGE`, `AGENT_PROJECTS` or `AGENT_REPORTS`: in the home's settings, or in the operator's shell
 * profile, which only they can clear.
 *
 * Nothing is ever lost: the folder stays as it is, since another agent may share it, and a different file the home already
 * holds, which only a session between the plugin's update and this upgrade writes, is kept in `.state/updates/`. The
 * settings go last, so a re-run after a failure finishes the job. What was copied is recorded just before them: a shell
 * profile keeps its value, and so does the server that runs this until the host restarts, and a later run must not bring
 * the old files over newer ones.
 *
 * Run by the upgrade skill via `run_upgrade`. Contract: prints a single-line JSON report as its LAST stdout line; exits
 * non-zero on failure.
 */
import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { backUp, backupsOf, newBackup } from '../../../src/home/backups';
import { readSettingsFile } from '../../../src/home/settings-scope';
import { copyFileSync, mkdirSync, renameSync, rmSync } from '../../../src/shared/home-files';
import { isRecord, stringsOf, valueAt } from '../../../src/shared/json-block';
import { claudeForm, expandTilde, isInside, resolvedPath } from '../../../src/shared/paths';
import { writeFileAtomic, writeJsonAtomic } from '../../../src/shared/utils';

const VERSION = '1.8.2';
const HOME = resolve(process.env.AGENT_HOME?.trim() || process.cwd());
const SETTINGS = ['settings.local.json', 'settings.json'].map((name) => join(HOME, '.claude', name));
const BRIDGE = join(HOME, '.claude', 'CLAUDE.md');
const MANUAL = join(HOME, 'AGENTS.md');
/** The folders already copied in, and the keys that were in the home's settings. */
const RECORD = join(backupsOf(HOME), `${VERSION}-folders.json`);

const FOLDERS = { AGENT_KNOWLEDGE: 'knowledge', AGENT_PROJECTS: 'projects', AGENT_REPORTS: 'reports' } as const;
/** What the bridge imports from them. */
const IMPORTS = ['@../knowledge/index.md', '@../knowledge/memory/index.md', '@../projects/TASKS.md'];

interface Move {
  name: string;
  from: string;
  to: string;
}

interface Report {
  copied: Record<string, number>;
  /** Where the home's own files are kept that the folder's took the place of, in this run or one that stopped. */
  kept: string[];
  /** Links in a folder, which weren't copied. */
  links: string[];
  /** Git repositories in a folder, whose history stays there. */
  repositories: string[];
  /** The folders copied in, still there. */
  left: string[];
  /** Settings no file of this home holds, such as a line in a shell profile, for the operator to remove. */
  setElsewhere: string[];
  /** What the bridge should import and doesn't, so it may still name an old folder. */
  notImported: string[];
  /** What is left to do, for the upgrade to do or to say. */
  next: string[];
  restore?: string;
}

const textOf = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf-8') : '');

const envOf = (path: string): Record<string, unknown> => {
  const { env } = readSettingsFile(path);
  return isRecord(env) ? env : {};
};

/** The value the home's settings give a key, '' for one they blank; undefined when neither file holds it. */
const inSettings = (key: string): string | undefined => {
  const value = SETTINGS.map(envOf).find((env) => key in env)?.[key];
  return value === undefined ? undefined : typeof value === 'string' ? value.trim() : '';
};

const recorded = (list: 'folders' | 'cleared'): string[] => stringsOf(readSettingsFile(RECORD)[list]);

const isOnlyInEnv = (key: string): boolean => inSettings(key) === undefined && Boolean(process.env[key]?.trim());

const pendingMoves = (): Move[] =>
  Object.entries(FOLDERS).flatMap(([key, name]) => {
    const to = join(HOME, name);
    const value = inSettings(key) ?? process.env[key]?.trim() ?? '';
    const from = value ? resolve(HOME, expandTilde(value)) : to;
    const isDone = isOnlyInEnv(key) && recorded('folders').includes(from);
    return isDone || resolvedPath(from) === resolvedPath(to) ? [] : [{ name, from, to }];
  });

const checkMove = ({ name, from }: Move): void => {
  if (!statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`This agent's ${name} folder is set to ${from}, which isn't there. Connect the disk or folder it is on, then run the upgrade again.`);
  }
  if (isInside(resolvedPath(HOME), resolvedPath(from))) {
    throw new Error(`This agent's ${name} folder is set to ${from}, which holds the home itself, so its files can't be told apart. Move the agent's own into ${join(HOME, name)} by hand, take the setting out, then run the upgrade again.`);
  }
};

interface Found {
  files: string[];
  folders: string[];
  links: string[];
  repositories: string[];
}

const NONE: Found = { files: [], folders: [], links: [], repositories: [] };

/** `others` are resolved paths, since two settings can spell one place differently. */
const foundIn = (folder: string, others: readonly string[]): Found =>
  readdirSync(folder, { withFileTypes: true })
    .map((entry): Found => {
      const path = join(folder, entry.name);
      if (entry.name === '.git') {
        return { ...NONE, repositories: [folder] };
      }
      // Another of the agent's folders kept inside this one is copied to its own place.
      if (entry.name === '.DS_Store' || (entry.isDirectory() && others.includes(resolvedPath(path)))) {
        return NONE;
      }
      if (entry.isDirectory()) {
        const inside = foundIn(path, others);
        return { ...inside, folders: [path, ...inside.folders] };
      }
      return entry.isSymbolicLink() ? { ...NONE, links: [path] } : { ...NONE, files: [path] };
    })
    .reduce(
      (all, some) => ({
        files: [...all.files, ...some.files],
        folders: [...all.folders, ...some.folders],
        links: [...all.links, ...some.links],
        repositories: [...all.repositories, ...some.repositories]
      }),
      NONE
    );

const sameFile = (a: string, b: string): boolean => statSync(a).size === statSync(b).size && readFileSync(a).equals(readFileSync(b));

const KEPT = `${VERSION}-kept`;
const PARTIAL = `.${VERSION}-partial`;

/** Read from disk, so what a run that stopped set aside is never forgotten. */
const keptFiles = (): string[] => {
  const updates = backupsOf(HOME);
  const folders = existsSync(updates) ? readdirSync(updates).filter((name) => name.startsWith(`${KEPT}-`)) : [];
  return folders
    .flatMap((name) => foundIn(join(updates, name), []).files)
    .filter((path) => basename(path) !== PARTIAL)
    .map((path) => relative(HOME, path));
};

const copyTo = (file: string, target: string): void => {
  mkdirSync(dirname(target), { recursive: true });
  // Under another name first, so a run that stops halfway leaves no half-written file to take for the home's own.
  const partial = join(dirname(target), PARTIAL);
  rmSync(partial, { force: true });
  copyFileSync(file, partial);
  const { atime, mtime } = statSync(file);
  utimesSync(partial, atime, mtime);
  renameSync(partial, target);
};

const copyFolder = (move: Move, moves: readonly Move[], aside: () => string): Pick<Report, 'links' | 'repositories'> & { copied: number } => {
  const { name, from, to } = move;
  const { files, folders, ...rest } = foundIn(from, moves.filter((other) => other !== move).map((other) => resolvedPath(other.from)));
  // An empty one counts too: a project is a folder with a `tasks/` in it.
  [from, ...folders].forEach((folder) => mkdirSync(join(to, relative(from, folder)), { recursive: true }));
  const pending = files
    .map((file) => ({ file, target: join(to, relative(from, file)) }))
    .filter(({ file, target }) => !existsSync(target) || !sameFile(file, target));
  pending.forEach(({ file, target }) => {
    if (existsSync(target)) {
      copyTo(target, join(aside(), name, relative(to, target)));
    }
    copyTo(file, target);
  });
  return { copied: pending.length, ...rest };
};

/** `holder` with one of its lists short of `dropped`; as it is when it holds no such list. */
const without = (holder: unknown, key: string, dropped: readonly string[]): unknown =>
  isRecord(holder) && Array.isArray(holder[key])
    ? { ...holder, [key]: holder[key].filter((item) => typeof item !== 'string' || !dropped.includes(item)) }
    : holder;

/** A settings file without the folder keys, the grants setup gave the folders, and a plans folder set inside one. */
const withoutFolders = (settings: Record<string, unknown>, moves: readonly Move[]): Record<string, unknown> => {
  const folders = moves.map(({ from }) => from);
  const rules = folders.flatMap((folder) => ['Read', 'Edit'].map((tool) => `${tool}(/${claudeForm(folder)}/**)`));
  const { env, permissions, sandbox, plansDirectory } = settings;
  // A folder that is also where the code is keeps the grant it has for that.
  const granted = stringsOf(valueAt(permissions, 'additionalDirectories')).map(resolvedPath);
  const ungranted = folders.filter((folder) => !granted.includes(resolvedPath(folder)));
  const isMoved = typeof plansDirectory === 'string' && folders.some((folder) => resolve(HOME, plansDirectory) === join(folder, 'plans'));
  return {
    ...settings,
    ...(isRecord(env) ? { env: Object.fromEntries(Object.entries(env).filter(([key]) => !(key in FOLDERS))) } : {}),
    ...(permissions === undefined ? {} : { permissions: without(permissions, 'allow', rules) }),
    ...(isRecord(sandbox) ? { sandbox: { ...sandbox, filesystem: without(sandbox.filesystem, 'allowWrite', ungranted) } } : {}),
    ...(isMoved ? { plansDirectory: './reports/plans' } : {})
  };
};

/** The ways a file can spell a folder: in full, from `~`, with forward slashes, and with each space escaped. */
const spellingsOf = (folder: string, prefix: string): string[] => {
  const paths = isInside(folder, HOME)
    ? [`${prefix}${relative(HOME, folder)}`]
    : [folder, ...(isInside(folder, homedir()) ? [join('~', relative(homedir(), folder))] : [])];
  return [...new Set(paths.flatMap((path) => [path, path.replaceAll('\\', '/')]).flatMap((path) => [path, path.replaceAll(' ', '\\ ')]))];
};

/**
 * Names the folders by their place in the home in a file setup filled with their paths: absolute for one outside it, else
 * relative to the file (`prefix` leads from it to the home). Setup never filled in the reports folder. The longest path
 * goes first, since one folder can hold another.
 */
const repoint = (path: string, prefix: string, moves: readonly Move[]): void => {
  const text = textOf(path);
  const next = moves
    .filter(({ name }) => name !== FOLDERS.AGENT_REPORTS)
    .toSorted((a, b) => b.from.length - a.from.length)
    .flatMap(({ name, from }) => spellingsOf(from, prefix).map((spelled) => ({ name, spelled })))
    .reduce(
      (current, { name, spelled }) =>
        current.replaceAll(new RegExp(`(?<![\\w/.~-])${RegExp.escape(spelled)}/`, 'g'), `${prefix}${name}/`),
      text
    );
  if (next !== text) {
    writeFileAtomic(path, next);
  }
};

const nextSteps = ({ kept, links, repositories, left, setElsewhere, notImported }: Omit<Report, 'next' | 'copied'>): string[] => [
  ...(kept.length > 0
    ? [`Sessions since the plugin's update wrote ${kept.join(', ')}. Read each, and bring back what only it has, such as feedback or that day's session log.`]
    : []),
  ...(links.length > 0 ? [`These links weren't copied: ${links.join(', ')}.`] : []),
  ...(setElsewhere.length > 0
    ? [`The operator takes ${setElsewhere.join(', ')} out of wherever they set it, such as their shell profile. Nothing reads it any more.`]
    : []),
  ...(left.length > 0
    ? [`The old folders are still there: ${left.join(', ')}. The operator can delete one once they have checked the home, unless another agent uses it.`]
    : []),
  ...(repositories.length > 0 ? [`Git history wasn't copied, and goes with the folder if it is deleted: ${repositories.join(', ')}.`] : []),
  ...(notImported.length > 0
    ? [`.claude/CLAUDE.md doesn't import ${notImported.join(', ')}. If a line there names an old folder, show it to the operator and put this in its place.`]
    : [])
];

const reportOf = (done: Partial<Report>): Report => {
  const bridge = textOf(BRIDGE).split(/\r?\n/).map((line) => line.trim());
  const state = {
    kept: [],
    links: [],
    repositories: [],
    left: [],
    setElsewhere: Object.keys(FOLDERS).filter((key) => isOnlyInEnv(key) && !recorded('cleared').includes(key)),
    notImported: existsSync(BRIDGE) ? IMPORTS.filter((line) => !bridge.includes(line)) : [],
    ...done
  };
  return { copied: {}, ...state, next: nextSteps(state) };
};

const migrate = (): Report => {
  const moves = pendingMoves();
  const holding = SETTINGS.filter((path) => Object.keys(envOf(path)).some((key) => key in FOLDERS));
  if (moves.length === 0 && holding.length === 0) {
    return reportOf({});
  }
  moves.forEach(checkMove);
  const changing = [...SETTINGS, BRIDGE, MANUAL].filter(existsSync);
  const restore = backUp(HOME, VERSION, changing);
  let folder: string | undefined;
  const aside = (): string => (folder ??= newBackup(backupsOf(HOME), KEPT));
  const results = moves.map((move) => ({ move, ...copyFolder(move, moves, aside) }));
  repoint(MANUAL, '', moves);
  repoint(BRIDGE, '../', moves);
  const left = moves.map(({ from }) => from);
  const held = Object.keys(FOLDERS).filter((key) => inSettings(key) !== undefined);
  writeJsonAtomic(RECORD, {
    folders: [...new Set([...recorded('folders'), ...left])],
    cleared: [...new Set([...recorded('cleared'), ...held])]
  });
  SETTINGS.filter(existsSync).forEach((path) => {
    const settings = readSettingsFile(path);
    const next = withoutFolders(settings, moves);
    if (!isDeepStrictEqual(settings, next)) {
      writeJsonAtomic(path, next);
    }
  });
  return reportOf({
    copied: Object.fromEntries(results.map(({ move, copied }) => [move.name, copied])),
    kept: keptFiles(),
    links: results.flatMap(({ links }) => links),
    repositories: results.flatMap(({ repositories }) => repositories),
    left,
    restore
  });
};

try {
  console.log(JSON.stringify({ ok: true, version: VERSION, ...migrate() }));
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.log(JSON.stringify({ ok: false, version: VERSION, error: reason, kept: keptFiles() }));
  process.exit(1);
}
