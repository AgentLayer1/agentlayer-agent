import { SUBSCRIPTION_MARKER } from '@/config';
import { parseEnvLine, parseEnvLines } from '@/shared/dotenv-line';
import { mkdirSync, rmSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import {
  ADAPTERS,
  parseSecretValue,
  secretRef,
  type AdapterName,
  type SecretRef
} from '@/keystore/registry';
import type { KeystoreAdapter } from '@/keystore/contract';
import { deleteFingerprint, fingerprintsDir, writeFingerprint } from '@/keystore/fingerprints';
import { readTextIfExists } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { basename, dirname } from 'node:path';

/**
 * Moving the values in a secrets file into an adapter's store and back, editing only the keys named, so comments, order
 * and every other key stay as written. Nothing here returns or prints a value.
 */

const readLines = (file: string): string[] => readTextIfExists(file).split('\n');

const keyOf = (line: string): string | undefined => parseEnvLine(line)?.key;

export const reasonOf = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err));

/** The key set on its first line with later duplicates dropped, or appended when new. */
export const setLine = (lines: readonly string[], key: string, value: string): string[] => {
  const first = lines.findIndex((line) => keyOf(line) === key);
  if (first === -1) {
    return [...(lines.at(-1) === '' ? lines.slice(0, -1) : lines), `${key}=${value}`, ''];
  }
  return lines.flatMap((line, index) => {
    if (index === first) {
      return [`${key}=${value}`];
    }
    return keyOf(line) === key ? [] : [line];
  });
};

/** Replaces the file in one rename, readable by its owner only. */
const writeOwnerOnly = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, text, 0o600);
};

/**
 * The value single-quoted, so the loader and a shell sourcing the file (a remote MCP launch line) both read it as
 * written; undefined for a value no such line holds: a blank one, a line break, a single quote, or one that would read
 * as a reference.
 */
const asLineValue = (value: string): string | undefined =>
  !value.trim() || /[\r\n']/.test(value) || parseSecretValue(value).kind !== 'plain' ? undefined : `'${value}'`;

/** How one kind of secrets file holds its keys. */
interface KeyFormat {
  read: (file: string) => Record<string, string>;
  write: (file: string, values: Readonly<Record<string, string>>) => void;
  remove: (file: string, key: string) => void;
  /** The value as the file holds it, or undefined when it can't. */
  encode: (value: string) => string | undefined;
}

/** `secrets/.env`: one `KEY=value` line per key. */
const DOTENV: KeyFormat = {
  read: (file) => parseEnvLines(readLines(file)),
  write: (file, values) =>
    writeOwnerOnly(
      file,
      Object.entries(values)
        .reduce((out, [key, value]) => setLine(out, key, value), readLines(file))
        .join('\n')
    ),
  remove: (file, key) =>
    writeOwnerOnly(
      file,
      readLines(file)
        .filter((line) => keyOf(line) !== key)
        .join('\n')
    ),
  encode: asLineValue
};

const settingsOf = (file: string): Record<string, unknown> => {
  const text = readTextIfExists(file);
  const parsed: unknown = text.trim() ? JSON.parse(text) : {};
  if (!isRecord(parsed)) {
    throw new Error(`${basename(file)} isn't a JSON object; fix or delete it first.`);
  }
  return parsed;
};

const envOf = (settings: Record<string, unknown>): Record<string, unknown> =>
  isRecord(settings.env) ? settings.env : {};

/**
 * `secrets/.env.claude.json`, the Claude Code settings the `agent` command starts a home with: its keys sit in `env`,
 * beside the marker that says the session bills the agent's own account.
 */
const CLAUDE_SETTINGS: KeyFormat = {
  read: (file) =>
    Object.fromEntries(
      Object.entries(envOf(settingsOf(file))).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
    ),
  write: (file, values) => {
    const settings = settingsOf(file);
    const env = { [SUBSCRIPTION_MARKER]: '1', ...envOf(settings), ...values };
    writeOwnerOnly(file, `${JSON.stringify({ ...settings, env }, null, 2)}\n`);
  },
  // Without its token the file would still mark the session as billed to the agent's own account while it runs on the
  // default login, so the token goes with the file.
  remove: (file) => rmSync(file, { force: true }),
  encode: (value) => (value.trim() && parseSecretValue(value).kind === 'plain' ? value : undefined)
};

const formatOf = (file: string): KeyFormat => (file.endsWith('.json') ? CLAUDE_SETTINGS : DOTENV);

/** What the file holds for the key, as written: a plain value, a store reference, or undefined. */
export const valueInFile = (file: string, key: string): string | undefined => formatOf(file).read(file)[key];

/** Writes a plain value into the file, owner-only, keeping every other key; no store is touched. */
export const saveInFile = (file: string, key: string, value: string): void =>
  formatOf(file).write(file, { [key]: value });

export interface Moved {
  moved: string[];
  failed: string[];
}

type Failed = { ok: false; key: string; error: string };

const failures = (results: readonly ({ ok: true } | Failed)[]): string[] =>
  results.flatMap((result) => (result.ok ? [] : [`${result.key}: ${result.error}`]));

/** The plain values in the file for the keys named, and why each other name has none to move. */
export const plainValues = (
  file: string,
  keys: readonly string[]
): { values: Record<string, string>; failed: string[] } => {
  const current = formatOf(file).read(file);
  const why = (key: string): string | undefined => {
    const value = current[key];
    if (value === undefined) {
      return `it has no line in ${basename(file)}`;
    }
    if (value === '') {
      return 'its line is empty';
    }
    return parseSecretValue(value).kind === 'plain' ? undefined : 'its line already points at a secret store';
  };
  return {
    values: Object.fromEntries(keys.flatMap((key) => (why(key) ? [] : [[key, current[key] ?? '']]))),
    failed: keys.flatMap((key) => {
      const reason = why(key);
      return reason ? [`${key}: ${reason}`] : [];
    })
  };
};

/**
 * Puts each value, trimmed as every reader trims it, in the adapter's store under this home, as `<KEY>` (or where the
 * key's line already points), reads it back, and only then points the key's line at it. A key already pointing there
 * keeps its line untouched. A key that fails keeps its line, and the store what it held; when the file can't be
 * written, every new item is taken back out before the error surfaces.
 */
export const storeKeys = async (
  file: string,
  home: string,
  values: Readonly<Record<string, string>>,
  adapterName: AdapterName = 'system'
): Promise<Moved> => {
  const adapter = ADAPTERS[adapterName];
  const format = formatOf(file);
  const current = format.read(file);
  type Stored = { ok: true; key: string; value: string; prior: string | undefined; rotated: boolean };
  const results = await Promise.all(
    Object.entries(values).map(async ([key, raw]): Promise<Stored | Failed> => {
      const value = raw.trim();
      if (!value) {
        return { ok: false, key, error: 'its value is empty' };
      }
      const existing = parseSecretValue(current[key] ?? '');
      const rotated = existing.kind === 'ref' && existing.adapter === adapterName;
      try {
        const prior = await adapter.get(home, key);
        const error = await adapter
          .set(home, key, value)
          .then(async () => ((await adapter.get(home, key)) === value ? undefined : "it didn't read back as stored"))
          .catch(reasonOf);
        if (error === undefined) {
          return { ok: true, key, value, prior, rotated };
        }
        await restore(adapter, home, key, prior);
        return { ok: false, key, error };
      } catch (err) {
        return { ok: false, key, error: reasonOf(err) };
      }
    })
  );
  const stored = results.flatMap((result) => (result.ok ? [result] : []));
  const moved = stored.filter(({ rotated }) => !rotated);
  if (moved.length > 0) {
    try {
      format.write(file, Object.fromEntries(moved.map(({ key }) => [key, secretRef(adapterName)])));
    } catch (err) {
      await Promise.all(moved.map(({ key, prior }) => restore(adapter, home, key, prior)));
      throw err;
    }
  }
  stored.forEach(({ key, value }) => {
    try {
      writeFingerprint(fingerprintsDir(file), key, value);
    } catch {
      // Best effort: the next read by a tool writes it again.
    }
  });
  return { moved: stored.map(({ key }) => key), failed: failures(results) };
};

/** Puts back what the item held before, or removes it when it held nothing. */
const restore = (adapter: KeystoreAdapter, home: string, key: string, prior: string | undefined): Promise<unknown> =>
  (prior === undefined ? adapter.delete(home, key) : adapter.set(home, key, prior)).catch(() => false);

/**
 * Writes each named key's stored value back into its line, then removes the key's fingerprint and the stored item. A
 * key that fails keeps its line.
 */
export const moveToFile = async (file: string, home: string, keys: readonly string[]): Promise<Moved> => {
  const format = formatOf(file);
  const name = basename(file);
  const current = format.read(file);
  const results = await Promise.all(
    keys.map(async (key): Promise<{ ok: true; key: string; ref: SecretRef; written: string } | Failed> => {
      const parsed = parseSecretValue(current[key] ?? '');
      if (parsed.kind !== 'ref') {
        return {
          ok: false,
          key,
          error: current[key] === undefined ? `it has no line in ${name}` : 'its value is already in the file'
        };
      }
      try {
        const value = await ADAPTERS[parsed.adapter].get(home, key);
        if (value === undefined) {
          return { ok: false, key, error: `the ${parsed.adapter} store holds no value for it` };
        }
        const written = format.encode(value);
        if (written === undefined) {
          return { ok: false, key, error: `its value can't be one ${name} line` };
        }
        return { ok: true, key, ref: parsed, written };
      } catch (err) {
        return { ok: false, key, error: reasonOf(err) };
      }
    })
  );
  const read = results.flatMap((result) => (result.ok ? [result] : []));
  if (read.length > 0) {
    format.write(file, Object.fromEntries(read.map(({ key, written }) => [key, written])));
  }
  const leftovers = await Promise.all(
    read.map(async ({ key, ref }) => {
      deleteFingerprint(fingerprintsDir(file), key);
      return ADAPTERS[ref.adapter].delete(home, key).then(
        () => [],
        (err: unknown) => [
          `${key}: now in ${name}, but its stored copy in ${ref.adapter} couldn't be removed: ${reasonOf(err)}`
        ]
      );
    })
  );
  return { moved: read.map(({ key }) => key), failed: [...failures(results), ...leftovers.flat()] };
};

/**
 * Removes the key's stored value when its line points at one, then the line and the fingerprint. True when a stored
 * value was removed too.
 */
export const deleteKey = async (file: string, home: string, key: string): Promise<boolean> => {
  const format = formatOf(file);
  const value = format.read(file)[key];
  if (value === undefined) {
    throw new Error(`${key} has no line in ${basename(file)}.`);
  }
  const parsed = parseSecretValue(value);
  // The stored value goes first: if the store refuses, the line stays, so running delete again can still find it.
  const removed = parsed.kind === 'ref' ? await ADAPTERS[parsed.adapter].delete(home, key) : false;
  format.remove(file, key);
  deleteFingerprint(fingerprintsDir(file), key);
  return removed;
};
