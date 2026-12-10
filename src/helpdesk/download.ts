import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DownloadedFile } from './types';
import { fetchSignal } from '@/shared/call-signal';
import { listDirs } from '@/shared/text';

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Each download's temp folder starts with this, so the old ones can be found and cleared. */
export const HELPDESK_PREFIX = 'helpdesk-';

/** Long enough for the session that asked for a file to read it. */
const KEEP_MS = 24 * 60 * 60 * 1000;

export const fetchFile = async (url: string, name: string): Promise<DownloadedFile> => {
  const response = await fetch(url, { signal: fetchSignal(120_000) });
  if (!response.ok) {
    throw new Error(`Attachment download failed (${response.status})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error(`Attachment is ${bytes.byteLength} bytes, over the ${MAX_ATTACHMENT_BYTES}-byte cap`);
  }
  return { name, contentType: response.headers.get('content-type') ?? 'application/octet-stream', bytes };
};

/** A file name that can't climb out of its folder or hide. */
export const safeName = (name: string): string =>
  basename(name.replace(/\\/g, '/'))
    .replace(/[^\w.\- ]/g, '_')
    .replace(/^\.+/, '') || 'attachment';

const modifiedAt = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

/** Clears earlier downloads past a day old: the tool returns a path the session reads after the call, so none goes sooner. */
const clearOld = (dir: string, now: number): void =>
  listDirs(dir)
    .filter((name) => name.startsWith(HELPDESK_PREFIX))
    .map((name) => join(dir, name))
    .filter((folder) => now - modifiedAt(folder) > KEEP_MS)
    .forEach((folder) => rmSync(folder, { recursive: true, force: true }));

/** Writes into a fresh temp folder, never the home: attachments are users' data. */
export const saveToTemp = (file: DownloadedFile, dir = tmpdir(), now = Date.now()): string => {
  clearOld(dir, now);
  const path = join(mkdtempSync(join(dir, HELPDESK_PREFIX)), safeName(file.name));
  writeFileSync(path, file.bytes);
  return path;
};
