import { runGroup } from '@/shared/process-group';

interface RunOptions {
  /** What the errors call the program. */
  label: string;
  /** The error when the program isn't installed, with how to install it. */
  missing: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

interface ToolOptions extends RunOptions {
  /** The useful part of a failed run's stderr; all of it by default. */
  failure?: (stderr: string) => string;
}

export interface ProgramRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a program to its end; a missing program, a cancel or a timeout throws, a failed exit comes back as a result. */
export const runProgram = async (argv: string[], { label, missing, cwd, timeoutMs, signal, env }: RunOptions): Promise<ProgramRun> => {
  const run = await runGroup(argv, { cwd, env, timeoutMs, signal }).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? missing : `${label} could not run: ${error.message}`);
  });
  if (run.stopped) {
    throw new Error(
      run.stopped === 'cancel' ? `${label} was cancelled.` : `${label} stopped after ${timeoutMs / 60_000} minutes.`
    );
  }
  return run;
};

/** Runs one of the media programs (ffmpeg, yap, yt-dlp) like `runProgram`, with a failed exit as an error too. */
export const runTool = async (
  argv: string[],
  { failure = (stderr) => stderr.trim(), ...options }: ToolOptions
): Promise<ProgramRun> => {
  const run = await runProgram(argv, options);
  if (run.exitCode !== 0) {
    throw new Error(`${options.label} failed: ${failure(run.stderr) || `exit ${run.exitCode}`}`);
  }
  return run;
};
