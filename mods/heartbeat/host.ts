import type { EngineInterface } from 'claude-code';

import { expandHome } from '../manuals/repo';
import { cliArgv, cliError } from '../shared/cli';
import { workspaceTitles } from './beat';

export const CMUX_BIN = '/Applications/cmux.app/Contents/Resources/bin/cmux';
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
  const listed = await cmux($, ['workspace', 'list']);
  return listed === null ? [] : workspaceTitles(listed);
}

/** A cmux CLI call's output, or null when it failed, timed out or cmux isn't there. */
export async function cmux($: EngineInterface, args: readonly string[], timeoutMs = CMUX_TIMEOUT_MS): Promise<string | null> {
  const ran = await $.process.run([CMUX_BIN, ...args], { timeoutMs }).catch(() => null);
  return ran?.exitCode === 0 ? ran.stdout.trim() : null;
}

/** Every folder the session can see: its root, and the directories the settings grant it, merged over every source. */
export async function foldersNow($: EngineInterface): Promise<string[]> {
  const [root, home, settings] = await Promise.all([
    $.session.root(),
    $.env.get('HOME'),
    $.settings.read().catch((): Readonly<Record<string, unknown>> => ({}))
  ]);
  const permissions: unknown = settings.permissions;
  const granted: unknown = typeof permissions === 'object' && permissions !== null ? Reflect.get(permissions, 'additionalDirectories') : undefined;
  const listed = Array.isArray(granted) ? granted.filter((entry): entry is string => typeof entry === 'string') : [];
  return [...new Set([root, ...listed.map((entry) => expandHome(entry, home))])];
}
