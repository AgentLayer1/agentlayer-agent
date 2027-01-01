import { FOLDERS } from '@/config';
import type { EngineContent } from '@/hosts/contract';
import { pdfText } from '@/shared/pdf-text';
import { readable } from '@/shared/readable';
import { isRecord } from '@/shared/json-block';
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { z } from 'zod';

/** A tool the runner carries out itself, in place of one the host would have brought. */
export interface HandTool {
  readonly description: string;
  readonly inputSchema: z.ZodObject;
  readonly run: (input: unknown) => Promise<readonly EngineContent[]>;
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_LINES = 2_000;
const MAX_CHARS = 100_000;

const READ_INPUT = z.object({
  file_path: z.string().describe('The absolute path of the file.'),
  offset: z.number().int().min(1).optional().describe('The first line to read; 1 when left out.'),
  limit: z.number().int().min(1).optional().describe(`How many lines to read; ${MAX_LINES} when left out.`)
});

/** The lines asked for, as many as fit, and where to carry on when some are left. */
const pageOf = (text: string, offset: number, limit: number): string => {
  const lines = text.split('\n');
  const asked = lines.slice(offset - 1, offset - 1 + limit);
  const { kept } = asked.reduce<{ kept: string[]; room: number }>(
    ({ kept: soFar, room }, line) =>
      room - line.length - 1 < 0 && soFar.length > 0
        ? { kept: soFar, room: -1 }
        : { kept: [...soFar, line.slice(0, MAX_CHARS)], room: room - line.length - 1 },
    { kept: [], room: MAX_CHARS }
  );
  const next = offset + kept.length;
  const isLineCut = kept.some((line, index) => line.length < (asked[index]?.length ?? 0));
  return [
    kept.join('\n'),
    ...(isLineCut ? [`[A line was cut at ${MAX_CHARS} characters.]`] : []),
    ...(next <= lines.length
      ? [`[Lines ${offset} to ${next - 1} of ${lines.length}. Read on with offset ${next}.]`]
      : [])
  ].join('\n');
};

const readTool: HandTool = {
  description:
    'Reads a file: text as its lines, a PDF as its text, an image as an image. A long one comes in parts; the last line says where to carry on.',
  inputSchema: READ_INPUT,
  run: async (input) => {
    const { file_path, offset = 1, limit = MAX_LINES } = READ_INPUT.parse(input);
    const path = readable(resolve(FOLDERS.HOME, file_path));
    const file = statSync(path);
    if (!file.isFile()) {
      throw new Error(`${file_path} isn't a file.`);
    }
    const kind = extname(path).toLowerCase();
    const image = IMAGE_TYPES[kind];
    if (image) {
      if (file.size > MAX_IMAGE_BYTES) {
        throw new Error(`${file_path} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB, too large to look at.`);
      }
      return [{ type: 'image', dataUrl: `data:${image};base64,${readFileSync(path).toString('base64')}` }];
    }
    const text = kind === '.pdf' ? await pdfText(path) : readFileSync(path, 'utf-8');
    if (text.includes('\0')) {
      throw new Error(`${file_path} isn't text.`);
    }
    return [{ type: 'text', text: pageOf(text, offset, limit) }];
  }
};

/** The host's own tools a job may ask for, by the names its instructions use. */
export const HAND_TOOLS: Readonly<Record<string, HandTool>> = { Read: readTool };

const pathIn = (input: unknown): string => {
  const path = isRecord(input) ? input.file_path : undefined;
  return typeof path === 'string' ? path : '';
};

/** The file a call to one of them names, in full. */
export const fileIn = (input: unknown): string => resolve(FOLDERS.HOME, pathIn(input));
