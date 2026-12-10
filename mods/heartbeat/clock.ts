import { atom, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';

import { cliArgv, cliError } from '../shared/cli';
import type { HeartbeatEvent } from '../types';
import { logged } from './beat';

// The heartbeat's band log lives in its session state; this handle and heartbeat.tsx's name the same atom.
const beat = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { owner: '' });

// The session root, not its cwd: a shell `cd` in a turn moves the cwd out of the home.
export async function runCli($: EngineInterface, args: readonly string[], stdin?: string): Promise<string> {
  const { exitCode, stdout, stderr } = await $.process.run(cliArgv($.plugin.root, args), {
    cwd: await $.session.root(),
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
