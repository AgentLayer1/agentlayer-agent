import type { EngineInterface } from 'claude-code';

export const CMUX_BIN = '/Applications/cmux.app/Contents/Resources/bin/cmux';
const CMUX_TIMEOUT_MS = 5000;

/** A cmux CLI call's output, or null when it failed, timed out or cmux isn't there. */
export async function cmux($: EngineInterface, args: readonly string[], timeoutMs = CMUX_TIMEOUT_MS): Promise<string | null> {
  const ran = await $.process.run([CMUX_BIN, ...args], { timeoutMs }).catch(() => null);
  return ran?.exitCode === 0 ? ran.stdout.trim() : null;
}
