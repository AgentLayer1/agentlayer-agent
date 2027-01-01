import { FOLDERS } from '@/config';
import { effectiveSettings } from '@/home/settings-scope';
import { policyDecision } from '@/hooks/policy';
import { isInside, resolvedPath } from '@/shared/paths';
import { resolve } from 'node:path';

/** The home's settings deny reading a file, so it wasn't read. */
export class ReadRefused extends Error {}

const BLOCKED = 'deny';

/** The path to open, and what the home's settings say of reading it, wherever its links lead. */
const ruledOn = (path: string): { readonly full: string; readonly decision?: string } => {
  const [full, home] = [resolve(path), FOLDERS.HOME];
  const isSecret = isInside(resolvedPath(full), resolvedPath(FOLDERS.SECRETS));
  const decision = isSecret
    ? BLOCKED
    : policyDecision({ kind: 'read', path: full }, { home, cwd: home, settings: effectiveSettings(home) })?.decision;
  return { full, decision };
};

/**
 * Throws when the home's settings deny reading `path`, wherever its links lead; else returns the path it checked, which
 * is the one to open. A tool that hands a file's contents back runs outside the sandbox and past the host's own Read
 * rules, so it asks this first.
 */
export const readable = (path: string): string => {
  const { full, decision } = ruledOn(path);
  if (decision === BLOCKED) {
    throw new ReadRefused(`This home's settings block the agent from reading ${path}, so it wasn't read. Only the operator can change that.`);
  }
  return full;
};

const isRuled = (path: string, isOpen: (decision?: string) => boolean): boolean => {
  try {
    return isOpen(ruledOn(path).decision);
  } catch {
    return false;
  }
};

/** Whether `readable` lets `path` through, for something to leave out without a word when it doesn't. */
export const isReadable = (path: string): boolean => isRuled(path, (decision) => decision !== BLOCKED);

/** The same with nobody there to ask: a file the home's settings ask about is left out too. */
export const isReadableUnasked = (path: string): boolean =>
  isRuled(path, (decision) => decision !== BLOCKED && decision !== 'force_ask');
