import { runGroup } from '@/shared/process-group';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const INSTALL_TIMEOUT_MS = 600_000;
const OUTPUT_TAIL = 2000;

export interface InstallResult {
  ok: boolean;
  dir: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  message: string;
}

/**
 * Whether a plugin folder has its packages, Chromium, and the headless shell, which downloads after it: what the setup
 * guides call ready (`al_packages_ready` in install/lib/homes.sh, `Test-Packages` in install/windows/homes.ps1).
 */
export const packagesReady = (root: string): boolean => {
  const browsers = join(root, 'node_modules', 'playwright-core', '.local-browsers');
  const names = existsSync(browsers) ? readdirSync(browsers) : [];
  return ['chromium-', 'chromium_headless_shell-'].every((prefix) =>
    names.some((name) => name.startsWith(prefix) && existsSync(join(browsers, name, 'INSTALLATION_COMPLETE')))
  );
};

/**
 * Uses the bun running this process. Async, so a server keeps answering while the
 * postinstall downloads Chromium.
 */
export const installDeps = async (dir: string, signal?: AbortSignal): Promise<InstallResult> => {
  const result = await runGroup([process.execPath, 'install'], { cwd: dir, timeoutMs: INSTALL_TIMEOUT_MS, signal });
  const ok = result.exitCode === 0 && !result.stopped;
  return {
    ok,
    dir,
    exitCode: result.exitCode ?? -1,
    stdout: result.stdout.slice(-OUTPUT_TAIL),
    stderr: result.stderr.slice(-OUTPUT_TAIL),
    message:
      result.stopped === 'timeout'
        ? `bun install timed out after ${INSTALL_TIMEOUT_MS / 60_000} minutes.`
        : result.stopped === 'cancel'
          ? 'bun install was cancelled.'
          : ok
            ? 'bun install completed.'
            : `bun install failed (exit ${result.exitCode}).`
  };
};
