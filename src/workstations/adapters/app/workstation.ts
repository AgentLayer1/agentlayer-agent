import { FOLDERS } from '@/config';
import { env } from '@/shared/env';
import type { Workstation } from '@/workstations/contract';
import { existsSync } from 'node:fs';

/** The Mac app's executable, which the app names on every command and session it starts. */
const APP_VAR = 'AGENTLAYER_APP';
// Longer than the app gives itself to open a session, so its own answer comes first, and shorter than it waits for the
// command that asked.
const ANSWER_MS = 20_000;
// A tick can have several to show, and has the Mac's plain kind to fall back on.
const NOTIFY_MS = 5_000;

/** Runs the app's executable and waits: what it said when it did what was asked, else throws with why. */
const ask = (args: string[], input = '', timeout = ANSWER_MS): string => {
  const { exitCode, stdout, stderr } = Bun.spawnSync([env(APP_VAR) ?? '', ...args], {
    stdin: Buffer.from(input),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout
  });
  if (exitCode === null) {
    throw new Error('The app didn’t answer in time. Check whether it opened before trying again.');
  }
  if (exitCode !== 0) {
    throw new Error(stderr.toString().trim() || 'The app couldn’t do it.');
  }
  return stdout.toString().trim();
};

// An app from before it could start Codex refuses the launcher by name and says nothing of why.
const hintingAtUpdate = (open: () => string): string => {
  try {
    return open();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(why.startsWith('Oppi starts only') ? `${why} Update Oppi for Mac, then try again.` : why);
  }
};

// A session keeps the variable after the app is moved or deleted, and then its lines are the operator's to run.
const isAppHere = (path: string | undefined): boolean => existsSync(path ?? '');

/** The Mac app, which opens a session in whichever workstation the operator chose in it, and a file in its default app. */
export const appWorkstation: Workstation = {
  isHere: (from) => isAppHere(from[APP_VAR]),
  // The prompt goes in as text: its file is in the home, where it could change before a shell reads it.
  start: ({ home, prompt, launcher, title, resume }) =>
    hintingAtUpdate(() =>
      ask(
        // A word of its own, so an app from before it says it doesn't know it, and never opens a new session on the answer.
        [resume ? 'resume-session' : 'open-session', '--home', home, '--launcher', launcher, '--title', title, ...(resume ? ['--session', resume] : [])],
        prompt
      )
    ),
  openFile: (home, path) => void ask(['open-file', '--home', home, '--path', path]),
  alert: {
    name: 'app',
    available: () => isAppHere(env(APP_VAR)),
    // Refused until the operator allowed the app notifications, which leaves this one to the Mac's plain kind.
    deliver: (title, body) => void ask(['notify', '--home', FOLDERS.HOME, '--title', title], body, NOTIFY_MS)
  }
};
