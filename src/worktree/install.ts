/**
 * A checkout's dependency install, under a Seatbelt profile on macOS: it writes the checkout and the package
 * manager's store and caches, reaches any host on port 443, reads no secret files and sees none of the server's
 * environment beyond what finds the tools, so a package's install scripts can't touch the rest of the machine. Off
 * macOS nothing confines it, and the result says so.
 */
import { agentHomePath, envWithoutSecrets, isAgentHome } from '@/shared/env';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from '@/shared/home-files';
import { isInside, resolvedPath } from '@/shared/paths';
import { readTextIfExists } from '@/shared/text';
import { detectPackageManager, LOCKFILES, readPkg } from '@/worktree/package-manager';
import { INSTALL_TIMEOUT_MS, PM_SHELL, runCapture, tail } from '@/worktree/run-capture';
import { installProfile } from '@/worktree/sandbox-profile';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

export interface InstallResult {
  checkout: string;
  packageManager: string;
  /** False off macOS, where nothing confines the install's scripts. */
  confined: boolean;
  ok: boolean;
  output: string;
  /** Which lockfiles the install created, changed or removed, or `lockfile unchanged`. */
  lockfile: string;
}

export const installDependencies = async ({
  checkout,
  signal
}: {
  checkout: string;
  signal?: AbortSignal;
}): Promise<InstallResult> => {
  if (!isAbsolute(checkout) || !existsSync(join(checkout, 'package.json'))) {
    throw new Error(`${checkout} is not an absolute path to a folder with a package.json.`);
  }
  const dir = realpathSync(checkout);
  const wide = [homedir(), agentHome()]
    .flatMap((folder) => (folder === undefined ? [] : [resolvedPath(folder)]))
    .find((folder) => isInside(folder, dir));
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
    const options = { env: installEnv(scratch, storeDir), timeoutMs: INSTALL_TIMEOUT_MS, signal, shell: PM_SHELL };
    const before = lockfilesIn(dir);
    const result = confined
      ? await runCapture(SANDBOX_EXEC, ['-f', profile, packageManager, 'install'], dir, options)
      : await runCapture(packageManager, ['install'], dir, options);
    return {
      checkout: dir,
      packageManager,
      confined,
      ok: result.ok,
      output: tail(result.output, 40),
      lockfile: lockfileChange(before, lockfilesIn(dir))
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
};

/** The agent home, when there is one: the CLI's `worktree` command can run outside any. */
const agentHome = (): string | undefined => {
  const home = agentHomePath();
  return isAgentHome(home) ? home : undefined;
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

/**
 * What an install sees of the server's environment: only what finds the tools, the registry and its certificates, so
 * a token the host exports (a GitHub or npm one) never reaches a package's install scripts.
 */
const PASSED_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TERM',
  'PNPM_HOME',
  'COREPACK_HOME',
  'BUN_INSTALL',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE'
];

const installEnv = (scratch: string, storeDir: string | undefined): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(envWithoutSecrets()).filter(([key]) => PASSED_ENV.includes(key))),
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

// Each lockfile's text, '' when absent: compared across the install itself, so a lockfile the repo doesn't track, or
// edits made before the install, are told apart from what the install changed.
const lockfilesIn = (dir: string): string[] => LOCKFILES.map(({ file }) => readTextIfExists(join(dir, file)));

const lockfileChange = (before: readonly string[], after: readonly string[]): string =>
  LOCKFILES.flatMap(({ file }, index) =>
    before[index] === after[index] ? [] : [`${file} ${before[index] ? (after[index] ? 'changed' : 'removed') : 'created'}`]
  ).join(', ') || 'lockfile unchanged';

/** Git with hooks and fsmonitor off: off macOS, an install script could have rewritten the checkout's git config. */
const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000
  }).trim();

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
