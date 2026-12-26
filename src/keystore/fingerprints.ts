import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { readTextIfExists } from '@/shared/text';
import { chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * A stored value's fingerprint, `secrets/fingerprints/<KEY>`: the length and SHA-256 of each form the value takes in
 * text (as is, and JSON-escaped), never the value. A process that doesn't read the secret store, such as a hook, redacts
 * a stored value by it.
 */
export interface Fingerprint {
  length: number;
  hash: string;
}

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const sha256 = (text: string): string => Bun.SHA256.hash(text, 'hex');

/** The value as written, and JSON-escaped as a transcript or a tool result holds it. */
export const textForms = (value: string): string[] => [...new Set([value, JSON.stringify(value).slice(1, -1)])];

/** `secrets/fingerprints/`, beside the home's `secrets/.env`. */
export const fingerprintsDir = (envFile: string): string => resolve(dirname(envFile), 'fingerprints');

const fileFor = (dir: string, key: string): string | undefined => (KEY.test(key) ? resolve(dir, key) : undefined);

const format = (value: string): string =>
  textForms(value)
    .map((form) => `${form.length} ${sha256(form)}\n`)
    .join('');

/** Writes the key's fingerprint when it differs from the one on disk. */
export const writeFingerprint = (dir: string, key: string, value: string): void => {
  const file = fileFor(dir, key);
  const next = format(value);
  if (file && readTextIfExists(file) !== next) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, next, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
};

export const deleteFingerprint = (dir: string, key: string): void => {
  const file = fileFor(dir, key);
  if (file) {
    rmSync(file, { force: true });
  }
};

/** The key's fingerprint, or none when there is none or it can't be read. */
export const readFingerprint = (dir: string, key: string): Fingerprint[] => {
  const file = fileFor(dir, key);
  try {
    return (file ? readTextIfExists(file) : '').split('\n').flatMap((line) => {
      const [length, hash] = line.split(' ');
      return length && hash ? [{ length: Number(length), hash }] : [];
    });
  } catch {
    return [];
  }
};

/** Each key's fingerprints grouped by length, then by hash. */
export const fingerprintIndex = (
  prints: ReadonlyMap<string, readonly Fingerprint[]>
): Map<number, Map<string, string>> => {
  const byLength = new Map<number, Map<string, string>>();
  prints.forEach((list, key) =>
    list.forEach(({ length, hash }) => byLength.set(length, (byLength.get(length) ?? new Map()).set(hash, key)))
  );
  return byLength;
};

/** Replaces every stretch of the text of this length whose hash is a key's with `<REDACTED:KEY>`. */
export const redactLength = (text: string, length: number, keyByHash: ReadonlyMap<string, string>): string => {
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  while (index + length <= text.length) {
    const key = keyByHash.get(sha256(text.slice(index, index + length)));
    if (key) {
      parts.push(text.slice(start, index), `<REDACTED:${key}>`);
      index += length;
      start = index;
    } else {
      index += 1;
    }
  }
  return parts.length > 0 ? `${parts.join('')}${text.slice(start)}` : text;
};
