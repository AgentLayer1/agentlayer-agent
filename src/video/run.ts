import type { ProgramRun } from '@/media/run';

/** A program's report: its JSON when stdout is JSON, else its text (stderr appended on a failure). */
export const reportOf = ({ exitCode, stdout, stderr }: ProgramRun): unknown => {
  const text = stdout.trim();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return exitCode === 0 ? text : [text, stderr.trim()].filter(Boolean).join('\n');
  }
};
