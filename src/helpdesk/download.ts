import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DownloadedFile } from './contract';
import { fetchSignal } from '@/shared/call-signal';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from '@/shared/home-files';
import { pluginName } from '@/shared/naming';
import { listDirs } from '@/shared/text';

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** The folder every download goes in, inside the temp folder: whatever is in it is ours to clear. */
export const downloadsFolder = (temp: string, plugin = pluginName()): string => join(temp, `${plugin}-helpdesk`);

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

const removeQuietly = (folder: string): void => {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // An old download that won't go is left for the system's temp cleanup; the new one still saves.
  }
};

/** Clears earlier downloads past a day old: the tool returns a path the session reads after the call, so none goes sooner. */
const clearOld = (folder: string, now: number): void =>
  listDirs(folder)
    .map((name) => join(folder, name))
    .filter((download) => now - modifiedAt(download) > KEEP_MS)
    .forEach(removeQuietly);

/** Writes into a fresh folder under the temp folder, never the home: attachments are users' data. */
export const saveToTemp = (file: DownloadedFile, temp = tmpdir(), now = Date.now()): string => {
  const folder = downloadsFolder(temp);
  mkdirSync(folder, { recursive: true });
  clearOld(folder, now);
  const path = join(mkdtempSync(join(folder, 'download-')), safeName(file.name));
  writeFileSync(path, file.bytes);
  return path;
};
