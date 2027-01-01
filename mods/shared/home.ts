import type { EngineInterface } from 'claude-code';

import { runCli } from './run-cli';

const RECHECK_MS = 60_000;

let cache: { home: Promise<string | undefined>; at: number } | undefined;

// Outside a home the CLI still names a folder, but says it isn't one.
const homeIn = (answer: string): string | undefined => {
  const parsed: unknown = JSON.parse(answer);
  return typeof parsed === 'object' &&
    parsed !== null &&
    'ok' in parsed &&
    parsed.ok === true &&
    'home' in parsed &&
    typeof parsed.home === 'string'
    ? parsed.home
    : undefined;
};

/** The session's agent home. A miss is asked again after a minute, so a folder set up as a home mid-session is picked up. */
export async function sessionHome($: EngineInterface): Promise<string | undefined> {
  const now = await $.clock.now();
  if (cache !== undefined && ((await cache.home) !== undefined || now - cache.at < RECHECK_MS)) {
    return cache.home;
  }
  const home = runCli($, ['ping']).then(homeIn).catch(() => undefined);
  cache = { home, at: now };
  return home;
}
