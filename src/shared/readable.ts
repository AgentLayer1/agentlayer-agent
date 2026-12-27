import { FOLDERS } from '@/config';
import { readUserSettings } from '@/home/settings-scope';
import { effectiveSettings, policyDecision } from '@/hooks/policy';
import { isInside, resolvedPath } from '@/shared/paths';
import { resolve } from 'node:path';

/** The home's settings deny reading a file, so it wasn't read. */
export class ReadRefused extends Error {}

/**
 * Throws when the home's settings deny reading `path`, wherever its links lead; else returns the path it checked, which
 * is the one to open. A tool that hands a file's contents back runs outside the sandbox and past the host's own Read
 * rules, so it asks this first.
 */
export const readable = (path: string): string => {
  const [full, home] = [resolve(path), FOLDERS.HOME];
  const isDenied = (): boolean => {
    const settings = effectiveSettings(home, readUserSettings().settings);
    return policyDecision({ kind: 'read', path: full }, { home, cwd: home, settings })?.decision === 'deny';
  };
  if (isInside(resolvedPath(full), resolvedPath(FOLDERS.SECRETS)) || isDenied()) {
    throw new ReadRefused(`This home's settings block the agent from reading ${path}, so it wasn't read. Only the operator can change that.`);
  }
  return full;
};

/** Whether `readable` lets `path` through, for something to leave out without a word when it doesn't. */
export const isReadable = (path: string): boolean => {
  try {
    return Boolean(readable(path));
  } catch {
    return false;
  }
};
