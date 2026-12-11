import { atom, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';

import { cliArgv, cliError } from '../shared/cli';
import type { HeartbeatEvent } from '../types';
import { logged, MINUTE_MS, workspaceTitles } from './beat';

const CMUX_BIN = '/Applications/cmux.app/Contents/Resources/bin/cmux';
const CMUX_TIMEOUT_MS = 5000;
// The tasks brief lists the sessions (its own 30-second bound) and reads every task, past the engine's 30-second default.
const CLI_TIMEOUT_MS = 2 * 60_000;

// The heartbeat's band log lives in its session state. The engine reads an atom only through a handle declared in the
// file that reads it, so each file of the heartbeat names the same atom itself.
const beat = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { owner: '' });

// macOS runs timers in the brief wakes of a sleeping machine, and a run started in one dies mid-response when the
// machine sleeps again. A wait that ends on time is the sign the machine stayed awake.
export const SETTLE_MS = 2 * MINUTE_MS;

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

/** One event on the heartbeat's band, folded with the ones before it. */
export async function note($: EngineInterface, event: HeartbeatEvent): Promise<void> {
  await update($, beat, (current) => ({ ...current, log: logged(current.log ?? [], event) }));
}

/** The titles of the cmux workspaces open now, across every agent on the machine; none without cmux. */
export async function workspacesNow($: EngineInterface): Promise<string[]> {
  const listed = await $.process.run([CMUX_BIN, 'workspace', 'list'], { timeoutMs: CMUX_TIMEOUT_MS }).catch(() => null);
  return listed?.exitCode === 0 ? workspaceTitles(listed.stdout) : [];
}
