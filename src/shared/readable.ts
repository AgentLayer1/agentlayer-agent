import { FOLDERS } from '@/config';
import { readUserSettings } from '@/home/settings-scope';
import { effectiveSettings, policyDecision } from '@/hooks/policy';
import { isInside, resolvedPath } from '@/shared/paths';
import { resolve } from 'node:path';

/**
 * Throws when the home's settings deny reading `path`, wherever its links lead; else returns it. A tool that hands a
 * file's contents back runs outside the sandbox and past the host's own Read rules, so it asks this first.
 */
export const readable = (path: string): string => {
  const [full, home] = [resolve(path), FOLDERS.HOME];
  const settings = effectiveSettings(home, readUserSettings().settings);
  const denied = policyDecision({ kind: 'read', path: full }, { home, cwd: home, settings })?.decision === 'deny';
  if (denied || isInside(resolvedPath(full), resolvedPath(FOLDERS.SECRETS))) {
    throw new Error(`This home's settings block the agent from reading ${path}, so it wasn't read (permissions.deny in .claude/settings.json). To have it read, copy it somewhere else in the home.`);
  }
  return path;
};
