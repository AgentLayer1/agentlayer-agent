import { runGroup } from '@/shared/process-group';

interface ToolOptions {
  /** What the errors call the program. */
  label: string;
  /** The error when the program isn't installed, with how to install it. */
  missing: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** The useful part of a failed run's stderr; all of it by default. */
  failure?: (stderr: string) => string;
}

/**
 * Runs one of the media programs (ffmpeg, yap, yt-dlp) to its end, turning a missing program, a cancel, a
 * timeout or a failed exit into one plain error.
 */
export const runTool = async (
  argv: string[],
  { label, missing, cwd, timeoutMs, signal, failure = (stderr) => stderr.trim() }: ToolOptions
): Promise<{ stdout: string; stderr: string }> => {
  const run = await runGroup(argv, { cwd, timeoutMs, signal }).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? missing : `${label} could not run: ${error.message}`);
  });
  if (run.stopped) {
    throw new Error(
      run.stopped === 'cancel' ? `${label} was cancelled.` : `${label} stopped after ${timeoutMs / 60_000} minutes.`
    );
  }
  if (run.exitCode !== 0) {
    throw new Error(`${label} failed: ${failure(run.stderr) || `exit ${run.exitCode}`}`);
  }
  return run;
};
