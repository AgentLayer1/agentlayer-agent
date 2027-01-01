import { runGroup } from '@/shared/process-group';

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
