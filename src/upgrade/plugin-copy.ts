/**
 * The one copy of the plugin every home runs on a computer where Codex installed it from a marketplace. Codex updates
 * such a plugin by itself as it starts and deletes the folder the last version was in, so a home that pointed there would
 * lose its hooks and tools mid-session. This copy only changes when it is asked to, and each of its parts is replaced
 * whole. It uses no package, since Codex's own folder has none installed.
 */
import { codexAccountsRoot } from '@/home/codex-account';
import { cpSync, mkdirSync, renameSync, rmSync } from '@/shared/home-files';
import { valueAt } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { existingTarget, isInside } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { withLease } from '@/shared/update-json';
import { writeJsonAtomic } from '@/shared/utils';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { installDeps, type InstallResult } from './deps';
import { compareSemver } from './version';

const MANIFEST = join('.claude-plugin', 'plugin.json');
const NOT_COPIED = ['.git', 'node_modules'];
// A copy cut off by a crash or a closed laptop; one this old is nobody's any more.
const ABANDONED_MS = 60 * 60_000;

/** Where it sits: beside the agents' own Codex accounts, outside every home, where an agent's shell can't write. */
export const pluginCopyOf = (userHome: string = homedir()): string => join(codexAccountsRoot(userHome), 'plugin');

const recordOf = (userHome: string): string => `${pluginCopyOf(userHome)}.json`;

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return undefined;
  }
};

const textIn = (path: string, key: string): string => {
  const value = valueAt(readJson(path), key);
  return typeof value === 'string' ? value : '';
};

/** The marketplace the copy is refreshed from, as its first copy recorded it; '' when there is no copy. */
export const copiedFrom = (userHome: string = homedir()): string => textIn(recordOf(userHome), 'marketplace');

/** The marketplace whose Codex folder `root` is a plugin's copy in; undefined when it is anywhere else. */
export const codexMarketplaceOf = (root: string, codexDir: string): string | undefined => {
  const [at, cache] = [existingTarget(root), existingTarget(join(codexDir, 'plugins', 'cache'))];
  const [marketplace, plugin, version, ...rest] = isInside(at, cache) ? relative(cache, at).split(sep) : [];
  return marketplace && plugin === pluginName() && version && rest.length === 0 ? marketplace : undefined;
};

/**
 * What Codex has fetched since `root`, when that is the copy: it updates the plugin by itself, and every home stays on the
 * copy until an upgrade. Undefined when nothing newer waits, and for a plugin that runs from anywhere else.
 */
export const fetchedSince = (
  root: string,
  cache: string,
  userHome: string = homedir()
): { readonly version: string; readonly dir: string } | undefined => {
  const marketplace = copiedFrom(userHome);
  if (!marketplace || existingTarget(root) !== existingTarget(pluginCopyOf(userHome))) {
    return undefined;
  }
  const folder = join(cache, marketplace, pluginName());
  return listDirs(folder)
    .map((name) => ({ dir: join(folder, name), version: textIn(join(folder, name, MANIFEST), 'version') }))
    .filter(({ version }) => compareSemver(version, textIn(join(root, MANIFEST), 'version')) > 0)
    .toSorted((first, second) => compareSemver(second.version, first.version))[0];
};

const localSource = (codexDir: string, marketplace: string): string | undefined => {
  try {
    const source = valueAt(
      Bun.TOML.parse(readFileSync(join(codexDir, 'config.toml'), 'utf-8')),
      'marketplaces',
      marketplace
    );
    const path = valueAt(source, 'source');
    return valueAt(source, 'source_type') === 'local' && typeof path === 'string' ? path : undefined;
  } catch {
    return undefined;
  }
};

export interface CopyRequest {
  /** The folder Codex runs the plugin's skills from: the version it chose. */
  readonly source: string;
  /** The operator's Codex folder. */
  readonly codexDir: string;
  readonly userHome?: string;
  readonly install?: (dir: string) => Promise<Pick<InstallResult, 'ok' | 'message' | 'stderr'>>;
}

export interface CopyResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly dir: string;
  readonly version: string;
  readonly message: string;
}

/** Why `source` can't be copied from, or null when it can. */
const problemWith = (source: string, userHome: string, codexDir: string): string | null => {
  const marketplace = codexMarketplaceOf(source, codexDir);
  if (!marketplace) {
    return `${source} isn't this plugin's folder in Codex, so there is nothing to copy. A plugin that runs from your own clone stays there.`;
  }
  const clone = localSource(codexDir, marketplace);
  if (clone) {
    return `${marketplace} is your own clone at ${clone}, and homes run straight from it.`;
  }
  const from = copiedFrom(userHome);
  if (from && from !== marketplace) {
    return `The copy every agent here runs comes from ${from}, and this one is from ${marketplace}. To change marketplace, run the setup guide.`;
  }
  return textIn(join(source, MANIFEST), 'name') === pluginName() && textIn(join(source, MANIFEST), 'version')
    ? null
    : `${source} has no manifest of this plugin.`;
};

// The first line that says what went wrong: the ones after it say only that the install stopped.
const reasonIn = (stderr: string): string =>
  stderr
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /error|denied|not found|failed/i.test(line)) ?? '';

const clearAbandoned = (root: string): void =>
  readdirSync(root)
    .filter((name) => /^plugin\.(new|old)-/.test(name))
    .map((name) => join(root, name))
    .filter((path) => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > ABANDONED_MS)
    .forEach((path) => rmSync(path, { recursive: true, force: true }));

/**
 * Brings the copy to the version in `source`: written beside it with its packages, then put in its place. Anything that
 * fails leaves the copy as it was.
 */
export const refreshPluginCopy = async ({
  source,
  userHome = homedir(),
  codexDir,
  install = installDeps
}: CopyRequest): Promise<CopyResult> => {
  const dir = pluginCopyOf(userHome);
  const current = textIn(join(dir, MANIFEST), 'version');
  const problem = problemWith(source, userHome, codexDir);
  if (problem) {
    return { ok: false, changed: false, dir, version: current, message: problem };
  }
  const version = textIn(join(source, MANIFEST), 'version');
  if (version === current && existsSync(join(dir, 'node_modules'))) {
    return { ok: true, changed: false, dir, version, message: `The copy is already ${version}.` };
  }
  const root = codexAccountsRoot(userHome);
  mkdirSync(root, { recursive: true });
  clearAbandoned(root);
  const id = randomUUID().slice(0, 8);
  const [made, old] = [join(root, `plugin.new-${id}`), join(root, `plugin.old-${id}`)];
  try {
    cpSync(source, made, {
      recursive: true,
      filter: (path) => !NOT_COPIED.includes(relative(source, path).split(sep)[0] ?? '')
    });
    const installed = await install(made);
    if (!installed.ok) {
      throw new Error(
        `its packages didn't install. ${[installed.message, reasonIn(installed.stderr)].filter(Boolean).join(' ')}`
      );
    }
    withLease(recordOf(userHome), (held) => {
      held();
      const had = existsSync(dir);
      if (had) {
        renameSync(dir, old);
      }
      try {
        renameSync(made, dir);
      } catch (error) {
        if (had) {
          renameSync(old, dir);
        }
        throw error;
      }
      writeJsonAtomic(recordOf(userHome), { marketplace: codexMarketplaceOf(source, codexDir), version });
    });
    rmSync(old, { recursive: true, force: true });
    return {
      ok: true,
      changed: true,
      dir,
      version,
      message: `The copy is now ${version}${current ? `, from ${current}` : ''}.`
    };
  } catch (error) {
    rmSync(made, { recursive: true, force: true });
    const why = error instanceof Error ? error.message : String(error);
    // Windows moves no folder a program still has open.
    const isOpen = process.platform === 'win32' && /\b(EPERM|EBUSY|EACCES)\b/.test(why);
    return { ok: false, changed: false, dir, version: current, message: `The copy was left as it was: ${why}${isOpen ? ' Something still runs from it: close your agents and their heartbeats, then run this from a terminal.' : ''}` };
  }
};
