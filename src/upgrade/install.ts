import { FOLDERS } from '@/config';
import { parseGitHubRemote, repoSlugFromPath } from '@/github/reads';
import { codexDataDir } from '@/hosts/adapters/codex/host';
import { envWithoutSecrets } from '@/shared/env';
import { pluginRepository, resolveEnv } from '@/shared/naming';
import { existingTarget, isInside } from '@/shared/paths';
import { runGroup } from '@/shared/process-group';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { copiedFrom, copyFetched, pluginCopyOf, refreshPluginCopy, wiringRoot, type CopyResult } from './plugin-copy';
import { compareSemver } from './version';

/** How the running plugin got onto this machine, which decides how it is brought up to date. */
export type Install =
  | { readonly kind: 'claude-marketplace'; readonly marketplace: string }
  | { readonly kind: 'codex'; readonly marketplace: string }
  | { readonly kind: 'checkout'; readonly root: string; readonly fork: boolean; readonly upstream: string }
  | { readonly kind: 'unknown' };

export interface InstallFacts {
  readonly root: string;
  readonly claudeDir: string;
  readonly codexDir: string;
  /** The upstream repo the plugin's manifest names, `owner/repo`. */
  readonly upstream: string;
  readonly hasGit: boolean;
  /** The fixed copy a Codex marketplace install runs from (plugin-copy.ts), and where it came from. */
  readonly copy?: { readonly dir: string; readonly marketplace: string };
  /** The checkout's `origin` as `owner/repo`, or null with none or one off GitHub. */
  readonly origin: string | null;
}

// The marketplace a host's cache names `root` by, its first folder under `cache`; undefined when `root` is elsewhere.
const cachedUnder = (cache: string, root: string): string | undefined =>
  isInside(root, cache) ? relative(cache, root).split(sep)[0] || undefined : undefined;

/**
 * Which install `facts` describe: a host's version-pinned cache by its path, else a git checkout, which is a fork unless
 * its origin is the upstream the manifest names. The maintainer's own checkout is a checkout like any other; it is never
 * behind, since it cuts the releases.
 */
export const installOf = (facts: InstallFacts): Install => {
  const claude = cachedUnder(join(facts.claudeDir, 'plugins', 'cache'), facts.root);
  if (claude) {
    return { kind: 'claude-marketplace', marketplace: claude };
  }
  const codex = cachedUnder(join(facts.codexDir, 'plugins', 'cache'), facts.root);
  if (codex) {
    return { kind: 'codex', marketplace: codex };
  }
  if (facts.copy?.marketplace && facts.root === facts.copy.dir) {
    return { kind: 'codex', marketplace: facts.copy.marketplace };
  }
  return facts.hasGit
    ? {
        kind: 'checkout',
        root: facts.root,
        fork: facts.origin?.toLowerCase() !== facts.upstream.toLowerCase(),
        upstream: facts.upstream
      }
    : { kind: 'unknown' };
};

/** The upstream repo the running plugin's manifest names, `owner/repo`, or null when it names none on GitHub. */
export const upstreamOf = (): string | null => {
  const repository = pluginRepository();
  return repository ? parseGitHubRemote(repository) : null;
};

/** The running plugin's install, read from this machine; each path compared as the disk resolves it. */
export const installNow = async (upstream: string): Promise<Install> => {
  const root = FOLDERS.ROOT;
  const hasGit = existsSync(join(root, '.git'));
  return installOf({
    root: existingTarget(root),
    claudeDir: existingTarget(resolveEnv('CLAUDE_CONFIG_DIR') ?? join(homedir(), '.claude')),
    codexDir: existingTarget(codexDataDir()),
    copy: { dir: existingTarget(pluginCopyOf()), marketplace: copiedFrom() },
    upstream,
    hasGit,
    origin: hasGit ? await repoSlugFromPath(root) : null
  });
};

/** Brings the fixed copy to the version in `source`, a folder of the operator's Codex. */
export const refreshCopyFrom = (source: string): Promise<CopyResult> =>
  refreshPluginCopy({ source, codexDir: codexDataDir() });

/** Brings it to the newest version their Codex has fetched, when Codex fetches the plugin at all. */
export const refreshCopy = (): Promise<CopyResult | null> => copyFetched(FOLDERS.ROOT, { codexDir: codexDataDir() });

/** The plugin folder this home's Codex wiring names. */
export const codexWiringRoot = (): string => wiringRoot(FOLDERS.ROOT, codexDataDir());

const RELEASE_TAG = /^[0-9a-f]+\trefs\/tags\/v(\d+\.\d+\.\d+)$/;

/** The newest `vX.Y.Z` among `git ls-remote --tags` lines, without its `v`; null with none. */
export const newestRelease = (lines: string): string | null =>
  lines
    .split('\n')
    .flatMap((line) => {
      const version = line.trim().match(RELEASE_TAG)?.[1];
      return version ? [version] : [];
    })
    .reduce<string | null>(
      (newest, version) => (newest === null || compareSemver(version, newest) > 0 ? version : newest),
      null
    );

const LS_REMOTE_TIMEOUT_MS = 20_000;

/**
 * The newest release tag on GitHub for `upstream`, over git's own protocol: no token, no API rate limit. Git never asks
 * for a password, so a private or missing repo fails at once, and its whole process group ends with the call. Throws
 * when GitHub can't be reached in time.
 */
export const latestRelease = async (upstream: string): Promise<string | null> => {
  const listed = await runGroup(
    ['git', 'ls-remote', '--tags', '--refs', `https://github.com/${upstream}.git`, 'refs/tags/v*'],
    { cwd: FOLDERS.HOME, timeoutMs: LS_REMOTE_TIMEOUT_MS, env: { ...envWithoutSecrets(), GIT_TERMINAL_PROMPT: '0' } }
  );
  if (listed.exitCode !== 0) {
    throw new Error(
      listed.stopped ? `git ls-remote ${listed.stopped}` : listed.stderr.trim() || 'git ls-remote failed'
    );
  }
  return newestRelease(listed.stdout);
};
