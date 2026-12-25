/**
 * What the plugin keeps for a home outside it, in the per-user local state directory, which no sync service touches: a
 * synced home's history, and an agent's own Codex account.
 */
import { pluginName, resolveEnv } from '@/shared/naming';
import { canonicalPath, isInside } from '@/shared/paths';
import { join, relative, sep } from 'node:path';

/** This plugin's folder there: under `%LOCALAPPDATA%` on Windows, the XDG `~/.local/state` elsewhere. */
export const localStateRoot = (userHome: string): string =>
  join(
    process.platform === 'win32'
      ? (resolveEnv('LOCALAPPDATA') ?? join(userHome, 'AppData', 'Local'))
      : join(userHome, '.local', 'state'),
    pluginName()
  );

/**
 * The home's location as a folder name: its path under the user's home (or its absolute path elsewhere) with separators
 * as dashes, e.g. `Documents-Agents-Oppi`. Two homes can still share one, so whoever uses it checks whose folder it is.
 */
export const pathName = (home: string, userHome: string): string => {
  const real = canonicalPath(home);
  const base = canonicalPath(userHome);
  return (
    (isInside(real, base) ? relative(base, real) : real)
      .split(sep)
      .map((segment) => segment.replace(/:$/, ''))
      .filter(Boolean)
      .join('-')
      .replace(/[^A-Za-z0-9._-]+/g, '-') || 'home'
  );
};
