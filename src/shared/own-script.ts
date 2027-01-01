import { bunFlags } from '@/shared/naming';

interface ScriptOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  readonly stdin?: string;
  readonly signal?: AbortSignal;
}

interface ScriptResult {
  readonly isOk: boolean;
  readonly out: string;
  /** Why it failed, in one line. */
  readonly why: string;
}

/**
 * Runs one of the plugin's own scripts for a program that holds something while it waits. Unlike `runGroup` it takes over
 * no signal of this process, whose own way out still has to run.
 */
export const runOwnScript = async (
  args: readonly string[],
  { cwd, env, timeoutMs, stdin, signal }: ScriptOptions
): Promise<ScriptResult> => {
  const child = Bun.spawn([process.execPath, ...bunFlags(), ...args], {
    cwd,
    env,
    stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
    signal,
    timeout: timeoutMs,
    killSignal: 'SIGKILL'
  });
  const [out, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]);
  return { isOk: code === 0, out, why: errors.trim().split('\n').at(-1) || `exit ${code}` };
};
