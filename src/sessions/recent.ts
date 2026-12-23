import { FOLDERS } from '@/config';
import { bunFlags } from '@/shared/naming';
import { resolve } from 'node:path';

const SESSIONS_SCRIPT = resolve(FOLDERS.ROOT, 'skills', 'attention', 'scripts', 'list_sessions.ts');

/**
 * The sessions active in the last six hours, one line each, or why they couldn't be listed: what anything proposing
 * work reads so it leaves out what a session already has.
 */
export const recentSessions = async (): Promise<string> => {
  const listed = Bun.spawn([process.execPath, ...bunFlags(), SESSIONS_SCRIPT, '--hours', '6', '--brief'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(listed.stdout).text(),
    new Response(listed.stderr).text(),
    listed.exited
  ]);
  return exitCode === 0
    ? stdout
    : `The session list didn't load (${stderr.trim() || `exit ${exitCode}`}); keep every candidate.`;
};
