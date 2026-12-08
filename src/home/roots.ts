/**
 * The home of a server whose client names its workspace only through MCP roots: Antigravity starts a plugin's server
 * in the plugin's folder, then answers `roots/list` with the session's workspace folders.
 */
import { homeAbove, loadSettingsEnv, pinHome } from '@/shared/settings-env';
import { fileURLToPath } from 'node:url';

/** This server was started to learn its home from the client's roots: Antigravity's, and only Antigravity's. */
export const SERVES_FROM_ROOTS = process.argv.includes('--home-from-roots');

/** The first root that sits in an agent home, or undefined. */
export const homeInRoots = (uris: string[]): string | undefined =>
  uris
    .filter((uri) => uri.startsWith('file://'))
    .map((uri) => homeAbove(fileURLToPath(uri)))
    .find((home) => home !== undefined);

// A roots read can outlive its wait, so a late reply could otherwise repin the server after a newer one did.
let pinned = false;

/** Pin the home the roots name and load its settings env, once per process; true when a home is pinned. */
export const useHomeInRoots = (uris: string[]): boolean => {
  if (pinned) {
    return true;
  }
  const home = homeInRoots(uris);
  if (home === undefined) {
    return false;
  }
  pinHome(home);
  loadSettingsEnv(home);
  pinned = true;
  return true;
};
