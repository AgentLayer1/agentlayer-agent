/**
 * A checkout's dependency install, under a Seatbelt profile on macOS: it writes the checkout and the package
 * manager's store and caches, reaches HTTPS, and reads no secrets, so a package's install scripts can't touch the
 * rest of the machine. Off macOS nothing confines it, and the result says so.
 */
import { agentHomePath, envWithoutSecrets } from '@/shared/env';
import { readTextIfExists } from '@/shared/text';
import { detectPackageManager, LOCKFILES, readPkg } from '@/worktree/package-manager';
import { INSTALL_TIMEOUT_MS, PM_SHELL, runCapture, tail } from '@/worktree/run-capture';
import { installProfile } from '@/worktree/sandbox-profile';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';

export interface InstallResult {
  checkout: string;
  packageManager: string;
  /** False off macOS, where nothing confines the install's scripts. */
  confined: boolean;
  ok: boolean;
  output: string;
  /** The lockfiles' `git diff --stat`, or `lockfile unchanged`. */
  lockfile: string;
}

export const installDependencies = async ({
  checkout,
  signal,
  timeoutMs = INSTALL_TIMEOUT_MS
}: {
  checkout: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<InstallResult> => {
  if (!isAbsolute(checkout) || !existsSync(join(checkout, 'package.json'))) {
    throw new Error(`${checkout} is not an absolute path to a folder with a package.json.`);
  }
  const dir = realpathSync(checkout);
  const wide = [homedir(), agentHome()].find((folder) => folder !== undefined && isWithin(dir, folder));
  if (wide) {
    throw new Error(`Installing in ${dir} would let its scripts write all of ${wide}; name the checkout itself.`);
  }

  const packageManager = detectPackageManager(dir, readPkg(dir));
  const confined = process.platform === 'darwin';
  const storeDir = packageManager === 'pnpm' ? pnpmStore(dir) : undefined;
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'agent-install-')));
  try {
    const scratch = join(base, 'tmp');
    mkdirSync(scratch);
    const profile = join(base, 'profile.sb');
    writeFileSync(
      profile,
      installProfile({ checkout: dir, scratch, extraWritable: cacheDirs(packageManager, storeDir) })
    );
    const options = { env: installEnv(scratch, storeDir), timeoutMs, signal, shell: PM_SHELL };
    const result = confined
      ? await runCapture(SANDBOX_EXEC, ['-f', profile, packageManager, 'install'], dir, options)
      : await runCapture(packageManager, ['install'], dir, options);
    return {
      checkout: dir,
      packageManager,
      confined,
      ok: result.ok,
      output: tail(result.output, 40),
      lockfile: lockfileDiff(dir)
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
};

/** The CLI's `worktree` command can run outside any agent home. */
const agentHome = (): string | undefined => {
  try {
    return agentHomePath();
  } catch {
    return undefined;
  }
};

const isWithin = (parent: string, path: string) => {
  const rel = relative(parent, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * Where each package manager keeps what it downloads, never where it keeps its own binaries: a script that could
 * write those would run unconfined the next time the operator calls them.
 */
const CACHE_DIRS: Record<string, string[]> = {
  pnpm: [join('Library', 'pnpm', 'store'), join('Library', 'Caches', 'pnpm')],
  bun: [join('.bun', 'install', 'cache')],
  npm: [join('.npm', '_cacache'), join('.npm', '_logs')],
  yarn: [join('Library', 'Caches', 'Yarn'), join('.yarn', 'berry', 'cache')]
};

const cacheDirs = (packageManager: string, storeDir: string | undefined): string[] => [
  ...(CACHE_DIRS[packageManager] ?? []).map((folder) => join(homedir(), folder)),
  ...(storeDir ? [storeDir] : [])
];

const installEnv = (scratch: string, storeDir: string | undefined): NodeJS.ProcessEnv => ({
  ...envWithoutSecrets(),
  TMPDIR: scratch,
  COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  // The sandbox can't read ~/.npmrc, so pnpm is told the store the last install used; another makes it recreate node_modules.
  ...(storeDir && { pnpm_config_store_dir: storeDir }),
  // With no terminal, an install that has to rebuild node_modules aborts unless told it may.
  pnpm_config_confirm_modules_purge: 'false',
  pnpm_config_update_notifier: 'false',
  npm_config_update_notifier: 'false'
});

/**
 * The pnpm store the checkout's last install linked from, else its main checkout's, so a fresh worktree installs from
 * the same store. `.modules.yaml` sits where an install script can rewrite it, so only an existing pnpm store reached
 * through no symlink is taken: never the home, nor a folder planted for a later install.
 */
const pnpmStore = (dir: string): string | undefined =>
  [dir, mainCheckout(dir)]
    .flatMap((candidate) => (candidate ? [candidate] : []))
    .map((candidate) =>
      readTextIfExists(join(candidate, 'node_modules', '.modules.yaml'))
        .match(/"?storeDir"?:\s*"?([^",\n]+)"?/)?.[1]
        ?.trim()
    )
    .find((store): store is string => store !== undefined && isPnpmStore(store));

const isPnpmStore = (path: string): boolean => {
  try {
    return PNPM_STORE.test(path) && realpathSync(path) === path && statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const PNPM_STORE = /^\/.+\/(\.pnpm-store|pnpm\/store)\/v\d+$/;

const mainCheckout = (dir: string): string | undefined => {
  try {
    return dirname(git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  } catch {
    return undefined;
  }
};

const lockfileDiff = (dir: string): string => {
  try {
    return (
      git(dir, ['diff', '--no-ext-diff', '--no-textconv', '--stat', '--', ...LOCKFILES.map(({ file }) => file)]) ||
      'lockfile unchanged'
    );
  } catch {
    return 'lockfile unchanged';
  }
};

/** Git with hooks and fsmonitor off: off macOS, an install script could have rewritten the checkout's git config. */
const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000
  }).trim();

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
