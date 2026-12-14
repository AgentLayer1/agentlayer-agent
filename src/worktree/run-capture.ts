import { runGroup } from '@/shared/process-group';

/**
 * Run a package-manager or git command, capturing output. NEVER inherit stdio — under the MCP server
 * this process's stdout is the stdio transport, so child output on it would corrupt the protocol.
 */
export const runCapture = async (
  command: string,
  args: string[],
  cwd: string,
  {
    env,
    timeoutMs,
    signal,
    shell
  }: { env?: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal; shell?: boolean }
): Promise<{ ok: boolean; output: string }> => {
  try {
    const result = await runGroup([command, ...args], { cwd, env, timeoutMs, signal, shell });
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
    const note =
      result.stopped === 'timeout'
        ? `\nstopped after ${timeoutMs / 1_000} s`
        : result.stopped === 'cancel'
          ? '\ncancelled'
          : '';
    return { ok: result.exitCode === 0 && !result.stopped, output: `${output}${note}` };
  } catch (error) {
    return { ok: false, output: (error as Error).message };
  }
};

export const INSTALL_TIMEOUT_MS = 1_200_000;

// The package managers' Windows shims are .cmd files, which start only through a shell.
export const PM_SHELL = process.platform === 'win32';

export const tail = (text: string, lines = 20) => text.split('\n').slice(-lines).join('\n');
