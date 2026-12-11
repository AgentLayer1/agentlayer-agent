import type { EngineInterface } from 'claude-code';

import { cliArgv, cliError } from '../shared/cli';
import { workspaceTitles } from './beat';

const CMUX_BIN = '/Applications/cmux.app/Contents/Resources/bin/cmux';
const CMUX_TIMEOUT_MS = 5000;
// A runner's tick lists the sessions (its own 30-second bound) and reads every task, past the engine's 30-second default.
const CLI_TIMEOUT_MS = 2 * 60_000;

// The session root, not its cwd: a shell `cd` in a turn moves the cwd out of the home.
export async function runCli($: EngineInterface, args: readonly string[], stdin?: string): Promise<string> {
  const { exitCode, stdout, stderr } = await $.process.run(cliArgv($.plugin.root, args), {
    cwd: await $.session.root(),
    timeoutMs: CLI_TIMEOUT_MS,
    ...(stdin !== undefined ? { stdin } : {})
  });
  if (exitCode !== 0) {
    throw cliError(stderr, args, exitCode);
  }
  return stdout;
}

/** The titles of the cmux workspaces open now, across every agent on the machine; none without cmux. */
export async function workspacesNow($: EngineInterface): Promise<string[]> {
  const listed = await $.process.run([CMUX_BIN, 'workspace', 'list'], { timeoutMs: CMUX_TIMEOUT_MS }).catch(() => null);
  return listed?.exitCode === 0 ? workspaceTitles(listed.stdout) : [];
}
