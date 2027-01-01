/**
 * A home's two Claude settings files. `settings.json` is shared: committed, synced and seeded, so it
 * holds the agent's policy and defaults. `settings.local.json` is this machine's. Lists merge across
 * the two and a local scalar wins. Close to a leaf on purpose, so skill scripts can import it.
 */
import { resolveEnv } from '@/shared/naming';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A settings file as an object: `{}` when there is no file, and a throw naming it when it can't be read or isn't a JSON object. */
export const readSettingsFile = (path: string): Json => {
  const text = (() => {
    try {
      return readFileSync(path, 'utf-8');
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
        return undefined;
      }
      throw new Error(`${path} can't be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
  if (text === undefined) {
    return {};
  }
  const parsed: unknown = (() => {
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error(`${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
  if (!isObject(parsed)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return parsed;
};

/** The operator's own Claude settings, for every project on the machine. */
export const userSettingsPath = (): string =>
  join(resolveEnv('CLAUDE_CONFIG_DIR') ?? join(homedir(), '.claude'), 'settings.json');

const holdsRules = (permissions: unknown): boolean =>
  permissions === undefined ||
  (isObject(permissions) &&
    [permissions.allow, permissions.ask, permissions.deny].every((list) => list === undefined || Array.isArray(list)));

/**
 * The user-level settings, which only ever add to a home's: a file that can't be read, parsed or used adds nothing, and
 * `problem` says why. A home's own files still throw, since they hold its protection.
 */
export const readUserSettings = (path: string = userSettingsPath()): { settings: Json; problem?: string } => {
  try {
    const settings = readSettingsFile(path);
    if (!holdsRules(settings.permissions)) {
      throw new Error(`${path} holds permissions that aren't lists of rules`);
    }
    return { settings };
  } catch (err) {
    return { settings: {}, problem: err instanceof Error ? err.message : String(err) };
  }
};

/** Both files and the view Claude Code acts on: lists combined, a local scalar or object over the shared one. */
export const readMergedSettings = (home: string): { shared: Json; local: Json; merged: Json } => {
  const shared = readSettingsFile(join(home, '.claude', 'settings.json'));
  const local = readSettingsFile(join(home, '.claude', 'settings.local.json'));
  return { shared, local, merged: mergeSettings(shared, local) };
};

/** Whether `rule` is in `permissions.ask`, so Claude Code stops for the operator before the call it names. */
export const asks = (settings: Json, rule: string): boolean =>
  isObject(settings.permissions) && Array.isArray(settings.permissions.ask) && settings.permissions.ask.includes(rule);

/**
 * Whether an ask or a deny rule covers a tool by its full name, as Claude Code reads one: the tool itself, its whole MCP
 * server, or a pattern with `*` anywhere in it. Never for an allow rule, which grants only what it names.
 */
export const coversTool = (rule: string, tool: string): boolean =>
  rule === tool || tool.startsWith(`${rule}__`) || (rule.includes('*') && !rule.includes('(') && new Bun.Glob(rule).match(tool));

/** Whether the operator is asked before every call of `tool`. */
export const asksFor = (settings: Json, tool: string): boolean =>
  (isObject(settings.permissions) && Array.isArray(settings.permissions.ask) ? settings.permissions.ask : [])
    .filter((rule): rule is string => typeof rule === 'string')
    .some((rule) => coversTool(rule, tool));

/** Keys Claude Code replaces whole rather than merging: the status line, and one marketplace's entry. */
const replacedWhole = (key: string, parent: string | undefined): boolean =>
  key === 'statusLine' || parent === 'extraKnownMarketplaces';

export const mergeSettings = (lower: Json, higher: Json, parent?: string): Json =>
  Object.fromEntries(
    [...new Set([...Object.keys(lower), ...Object.keys(higher)])].map((key) => {
      const [under, over] = [lower[key], higher[key]];
      if (over === undefined) {
        return [key, under];
      }
      if (Array.isArray(under) && Array.isArray(over)) {
        return [key, [...under, ...over.filter((entry) => !under.includes(entry))]];
      }
      return [
        key,
        isObject(under) && isObject(over) && !replacedWhole(key, parent) ? mergeSettings(under, over, key) : over
      ];
    })
  );

/** What holds in a home: the operator's own Claude settings under the home's two, as Claude Code applies them there. */
export const effectiveSettings = (home: string, userSettings: Json = readUserSettings().settings): Json =>
  mergeSettings(userSettings, readMergedSettings(home).merged);
