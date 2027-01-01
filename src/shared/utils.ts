import { FOLDERS } from '@/config';
import { mkdirSync, renameSync, rmSync, writable, writeFileSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { resolvedPath } from '@/shared/paths';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync } from 'fs';
import { dirname, relative } from 'path';

// ── Async helpers ─────────────────────────────────────────────────────

/** `run` over `items`, `size` at a time, in order: a cap on how many requests one call puts in flight. */
export const inChunks = async <T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> => {
  const chunks = Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
  return chunks.reduce<Promise<R[]>>(async (done, chunk) => [...(await done), ...(await Promise.all(chunk.map(run)))], Promise.resolve([]));
};

// ── Path helpers ──────────────────────────────────────────────────────

/**
 * Render a path as repo-root-relative so user-facing output never leaks
 * `/Users/<name>/Documents/...` absolute paths. Paths already outside the
 * repo root are returned unchanged — better than producing a `../../foo`
 * trail.
 */
export function repoRelative(absolutePath: string): string {
  const rel = relative(FOLDERS.ROOT, absolutePath);
  return rel.startsWith('..') || rel === '' ? absolutePath : rel;
}

// ── Filesystem helpers ────────────────────────────────────────────────

/**
 * Atomic write: serialise to a uniquely named sibling temp file, then rename. A crash leaves the
 * previous file intact, and concurrent writers never share a temp file.
 */
export function writeFileAtomic(path: string, content: string | Uint8Array, mode?: number): void {
  // A symlinked file (settings kept in a dotfiles repo) is written through, never replaced by a copy, once `writable`
  // allows where it leads.
  const target = resolvedPath(writable(path));
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  // A rewrite keeps the file's permissions (a settings file the operator made 0600 stays 0600).
  const existing = statSync(target, { throwIfNoEntry: false });
  const keep = mode ?? (existing ? existing.mode & 0o7777 : undefined);
  try {
    // Created with the final mode, so a secret is never readable by others between the write and the chmod.
    writeFileSync(tmp, content, { mode: keep ?? 0o666, flag: 'wx' });
    if (keep !== undefined) {
      chmodSync(tmp, keep);
    }
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** What went wrong, in the words of whatever was thrown. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const countOf = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? '' : 's'}`;

/** Atomic JSON write — thin wrapper over `writeFileAtomic`. */
export function writeJsonAtomic(path: string, value: unknown, mode?: number): void {
  writeFileAtomic(path, JSON.stringify(value, null, 2), mode);
}

const isUnreadable = (path: string): boolean => {
  if (!existsSync(path)) {
    return false;
  }
  try {
    return !isRecord(JSON.parse(readFileSync(path, 'utf-8')));
  } catch {
    return true;
  }
};

/**
 * What a JSON file that won't parse as an object is told: fix it or remove it.
 */
export const invalidJson = (path: string): string => `${path} is not valid JSON; fix or remove it, then try again.`;

/**
 * What's wrong with a JSON file that should hold an object, or '' when it reads or is missing (which reads as empty).
 */
export const jsonProblem = (path: string): string => (isUnreadable(path) ? invalidJson(path) : '');

/**
 * Replaces a JSON file, unless it won't parse: that one is left for the operator rather than written over.
 */
export const writeJsonChecked = (path: string, value: unknown): void => {
  const problem = jsonProblem(path);
  if (problem) {
    throw new Error(problem);
  }
  writeJsonAtomic(path, value);
};

/**
 * A maker of short random ids, `<prefix>-xxxx`.
 */
export const shortId = (prefix: string) => (): string => `${prefix}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * An id from `makeId` that `taken` doesn't hold yet.
 */
export const freshId = (taken: ReadonlySet<string>, makeId: () => string): string => {
  const id = makeId();
  return taken.has(id) ? freshId(taken, makeId) : id;
};

/**
 * The value of `--<name>=<value>` among a command's arguments.
 */
export const flagOf = (args: readonly string[], name: string): string | undefined =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
