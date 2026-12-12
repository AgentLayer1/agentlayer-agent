import { FOLDERS } from '@/config';
import { parseGitHubRemote } from '@/github/reads';
import { codexDataDir } from '@/hosts/codex';
import { resolveEnv } from '@/shared/naming';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { compareSemver } from './version';

const execFileAsync = promisify(execFile);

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
  /** The checkout's `origin` as `owner/repo`, or null with none or one off GitHub. */
  readonly origin: string | null;
}

// The first folder of `root` under `cache`, the marketplace a host's cache names it by; undefined when `root` is elsewhere.
const cachedUnder = (cache: string, root: string): string | undefined => {
  const path = relative(cache, root);
  const [first] = path.split(sep);
  return path && !path.startsWith('..') && !isAbsolute(path) ? first : undefined;
};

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
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(FOLDERS.ROOT, '.claude-plugin', 'plugin.json'), 'utf-8'));
    const repository =
      typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'repository') : undefined;
    return typeof repository === 'string' ? parseGitHubRemote(repository) : null;
  } catch {
    return null;
  }
};

const GIT_TIMEOUT_MS = 20_000;

// Never asks for a password: a private or missing repo fails at once instead of waiting on a prompt nobody sees.
const git = async (args: readonly string[]): Promise<string> =>
  (
    await execFileAsync('git', [...args], {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
  ).stdout;

// Each side of the path comparison as the disk resolves it, so a symlinked `~/.claude` still holds its own cache.
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** The running plugin's install, read from this machine. */
export const installNow = async (upstream: string): Promise<Install> => {
  const root = FOLDERS.ROOT;
  const hasGit = existsSync(join(root, '.git'));
  const origin = hasGit
    ? parseGitHubRemote(await git(['-C', root, 'remote', 'get-url', 'origin']).catch(() => ''))
    : null;
  return installOf({
    root: real(root),
    claudeDir: real(resolveEnv('CLAUDE_CONFIG_DIR') ?? join(homedir(), '.claude')),
    codexDir: real(codexDataDir()),
    upstream,
    hasGit,
    origin
  });
};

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

/**
 * The newest release tag on GitHub for `upstream`, over git's own protocol: no token, no API rate limit. Throws when
 * GitHub can't be reached in time.
 */
export const latestRelease = async (upstream: string): Promise<string | null> =>
  newestRelease(await git(['ls-remote', '--tags', '--refs', `https://github.com/${upstream}.git`, 'refs/tags/v*']));
