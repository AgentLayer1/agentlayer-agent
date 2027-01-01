/**
 * The one copy of the plugin every home runs on a computer where Codex installed it from a marketplace. Codex updates
 * such a plugin by itself as it starts and deletes the folder the last version was in, so a home that pointed there would
 * lose its hooks and tools mid-session. This copy only changes when it is asked to, and each of its parts is replaced
 * whole. It uses no package, since Codex's own folder has none installed.
 */
import { codexAccountsRoot } from '@/home/codex-account';
import { cpSync, mkdirSync, renameSync, rmSync } from '@/shared/home-files';
import { isRecord, valueAt } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { existingTarget, isInside } from '@/shared/paths';
import { listDirs } from '@/shared/text';
import { withLease } from '@/shared/update-json';
import { writeJsonAtomic } from '@/shared/utils';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { installDeps, packagesReady, type InstallResult } from './deps';
import { compareSemver } from './version';

const MANIFEST = join('.claude-plugin', 'plugin.json');
const NOT_COPIED = ['.git', 'node_modules'];
// A copy cut off by a crash or a closed laptop; one this old is nobody's any more.
const ABANDONED_MS = 60 * 60_000;

/** Where it sits: beside the agents' own Codex accounts, outside every home, where an agent's shell can't write. */
export const pluginCopyOf = (userHome: string = homedir()): string => join(codexAccountsRoot(userHome), 'plugin');

/** Inside the copy, so the code and where it came from are always replaced together. */
const originOf = (copy: string): string => join(copy, '.codex-marketplace.json');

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

/** The marketplace the copy came from; '' when there is no copy. */
export const copiedFrom = (userHome: string = homedir()): string =>
  textIn(originOf(pluginCopyOf(userHome)), 'marketplace');

const cacheIn = (codexDir: string): string => join(codexDir, 'plugins', 'cache');

/** The marketplace whose folder in Codex's plugin cache `root` is a copy from; undefined when it is anywhere else. */
export const codexMarketplaceOf = (root: string, cache: string): string | undefined => {
  const [at, kept] = [existingTarget(root), existingTarget(cache)];
  const [marketplace, plugin, version, ...rest] = isInside(at, kept) ? relative(kept, at).split(sep) : [];
  return marketplace && plugin === pluginName() && version && rest.length === 0 ? marketplace : undefined;
};

const versionOf = (root: string): string => textIn(join(root, MANIFEST), 'version');

interface Cached {
  readonly version: string;
  readonly dir: string;
}

const newestCached = (cache: string, marketplace: string): Cached | undefined => {
  const folder = join(cache, marketplace, pluginName());
  return listDirs(folder)
    .map((name) => ({ dir: join(folder, name), version: versionOf(join(folder, name)) }))
    .filter(({ version }) => version)
    .toSorted((first, second) => compareSemver(second.version, first.version))[0];
};

/**
 * What Codex has fetched since `root`, when that is the copy: it updates the plugin by itself, and every home stays on the
 * copy until an upgrade. Undefined when nothing newer waits, and for a plugin that runs from anywhere else.
 */
export const fetchedSince = (
  root: string,
  cache: string,
  userHome: string = homedir()
): Cached | undefined => {
  const marketplace = copiedFrom(userHome);
  if (!marketplace || existingTarget(root) !== existingTarget(pluginCopyOf(userHome))) {
    return undefined;
  }
  const newest = newestCached(cache, marketplace);
  return newest && compareSemver(newest.version, versionOf(root)) > 0 ? newest : undefined;
};

const codexConfig = (codexDir: string): unknown => {
  try {
    return Bun.TOML.parse(readFileSync(join(codexDir, 'config.toml'), 'utf-8'));
  } catch {
    return undefined;
  }
};

const localSource = (config: unknown, marketplace: string): string | undefined => {
  const source = valueAt(config, 'marketplaces', marketplace);
  const path = valueAt(source, 'source');
  return valueAt(source, 'source_type') === 'local' && typeof path === 'string' ? path : undefined;
};

/** What the operator's Codex has this plugin from, as far as its config says. */
type PluginSource =
  | { readonly kind: 'marketplace'; readonly name: string }
  | { readonly kind: 'clone' }
  /** It has none turned on, or its config can't be read. */
  | { readonly kind: 'unknown' };

const sourceIn = (codexDir: string): PluginSource => {
  const config = codexConfig(codexDir);
  const plugins = valueAt(config, 'plugins');
  const self = `${pluginName()}@`;
  const names = Object.entries(isRecord(plugins) ? plugins : {})
    .filter(([id, entry]) => id.startsWith(self) && valueAt(entry, 'enabled') !== false)
    .map(([id]) => id.slice(self.length));
  if (names.some((name) => localSource(config, name))) {
    return { kind: 'clone' };
  }
  const [name] = names;
  return name ? { kind: 'marketplace', name } : { kind: 'unknown' };
};

/**
 * The folder a home's Codex wiring names when it is written from `own`: the fixed copy, once there is one, since `own` may
 * be a folder Claude Code or Codex replaces; `own` where Codex runs a clone.
 */
export const wiringRoot = (own: string, codexDir: string, userHome: string = homedir()): string => {
  const copy = pluginCopyOf(userHome);
  return versionOf(copy) && sourceIn(codexDir).kind !== 'clone' ? copy : own;
};

export interface CopyRequest {
  /** The folder Codex runs the plugin's skills from: the version it chose. */
  readonly source: string;
  /** The operator's Codex folder. */
  readonly codexDir: string;
  readonly userHome?: string;
  /** The operator picked another marketplace than the one the copy came from. */
  readonly isSwitch?: boolean;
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
const problemWith = ({ source, codexDir, isSwitch }: CopyRequest, userHome: string): string | null => {
  const marketplace = codexMarketplaceOf(source, cacheIn(codexDir));
  if (!marketplace) {
    return `${source} isn't this plugin's folder in Codex, so there is nothing to copy. A plugin that runs from your own clone stays there.`;
  }
  const clone = localSource(codexConfig(codexDir), marketplace);
  if (clone) {
    return `${marketplace} is your own clone at ${clone}, and homes run straight from it.`;
  }
  const from = copiedFrom(userHome);
  if (from && from !== marketplace && !isSwitch) {
    return `The copy every agent here runs comes from ${from}, and this one is from ${marketplace}. To change marketplace, run the setup guide.`;
  }
  return textIn(join(source, MANIFEST), 'name') === pluginName() && versionOf(source)
    ? null
    : `${source} has no manifest of this plugin.`;
};

// The first line that says what went wrong: the ones after it say only that the install stopped.
const reasonIn = (stderr: string): string =>
  stderr
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /error|denied|not found|failed/i.test(line)) ?? '';

const failureOf = ({ message, stderr }: Pick<InstallResult, 'message' | 'stderr'>): string =>
  [message, reasonIn(stderr)].filter(Boolean).join(' ');

/** Removes what a refresh left beside the copy; what can't be removed now, the next one clears. */
const tidy = (path: string): void => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    return;
  }
};

const clearAbandoned = (root: string): void =>
  readdirSync(root)
    .filter((name) => /^plugin\.(new|old)-/.test(name))
    .map((name) => join(root, name))
    .filter((path) => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > ABANDONED_MS)
    .forEach((path) => rmSync(path, { recursive: true, force: true }));

/**
 * Brings the copy to the version in `source`: written beside it with its packages, then put in its place. Anything that
 * fails leaves the copy as it was. It never goes back a version, except to follow the operator to another marketplace.
 */
export const refreshPluginCopy = async (request: CopyRequest): Promise<CopyResult> => {
  const { source, userHome = homedir(), codexDir, install = installDeps } = request;
  const dir = pluginCopyOf(userHome);
  const [version, before] = [versionOf(source), versionOf(dir)];
  const marketplace = codexMarketplaceOf(source, cacheIn(codexDir));
  const unchanged = (ok: boolean, message: string): CopyResult => ({
    ok,
    changed: false,
    dir,
    version: versionOf(dir),
    message
  });
  const isThere = (): boolean =>
    copiedFrom(userHome) === marketplace && compareSemver(versionOf(dir), version) >= 0;

  const problem = problemWith(request, userHome);
  if (problem) {
    return unchanged(false, problem);
  }
  if (isThere()) {
    const repair = packagesReady(dir) ? undefined : await install(dir);
    return !repair || packagesReady(dir)
      ? unchanged(true, `The copy is already ${before}${repair ? ', and has its packages again' : ''}.`)
      : unchanged(false, `The copy is ${before}, but its packages didn't install. ${failureOf(repair)}`);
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
    writeJsonAtomic(originOf(made), { marketplace });
    const installed = await install(made);
    if (!installed.ok) {
      throw new Error(`its packages didn't install. ${failureOf(installed)}`);
    }
    const isOvertaken = withLease(dir, (held) => {
      held();
      // The install took minutes: another may have brought a newer version since, or the operator another marketplace.
      const overruled = problemWith(request, userHome);
      if (overruled) {
        throw new Error(overruled);
      }
      if (isThere()) {
        return true;
      }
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
      return false;
    });
    tidy(isOvertaken ? made : old);
    return isOvertaken
      ? unchanged(true, `The copy is already ${versionOf(dir)}.`)
      : { ok: true, changed: true, dir, version, message: `The copy is now ${version}${before ? `, from ${before}` : ''}.` };
  } catch (error) {
    tidy(made);
    const why = error instanceof Error ? error.message : String(error);
    // Windows moves no folder a program still has open.
    const isOpen = process.platform === 'win32' && /\b(EPERM|EBUSY|EACCES)\b/.test(why);
    return unchanged(
      false,
      `The copy was left as it was: ${why}${isOpen ? ' Something still runs from it: close your agents and their heartbeats, then run this from a terminal.' : ''}`
    );
  }
};

/**
 * Brings the copy to the newest version Codex has fetched, making the first one where there is none. Null when Codex
 * fetches no version, and from the copy itself: only the upgrade replaces the code its own session runs.
 */
export const copyFetched = async (
  own: string,
  { codexDir, userHome = homedir(), ...rest }: Omit<CopyRequest, 'source'>
): Promise<CopyResult | null> => {
  const from = sourceIn(codexDir);
  const newest = from.kind === 'marketplace' ? newestCached(cacheIn(codexDir), from.name) : undefined;
  return newest && existingTarget(own) !== existingTarget(pluginCopyOf(userHome))
    ? refreshPluginCopy({ source: newest.dir, codexDir, userHome, ...rest })
    : null;
};
