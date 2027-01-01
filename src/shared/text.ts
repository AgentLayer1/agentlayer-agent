import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

export const toLf = (text: string): string => text.replace(/\r\n/g, '\n');

/** Lowercase letters and digits joined by single hyphens, at most 50 characters; '' when the text has none. */
export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);

/** Text broken into lines of at most `width` characters at spaces, for a terminal; a longer word keeps its own line. */
export const wrap = (text: string, width: number): string[] =>
  text.split(' ').reduce<string[]>((lines, word) => {
    const last = lines.at(-1);
    return last !== undefined && last.length + 1 + word.length <= width
      ? [...lines.slice(0, -1), `${last} ${word}`]
      : [...lines, word];
  }, []);

/** Text a tool hands back, cut to a character budget with the cut said, so the model knows to ask for more. */
export const clip = (text: string, maxChars: number): string =>
  text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars)}\n\n…[truncated at ${maxChars} of ${text.length} chars — pass a larger limit or narrow the request]`;

/**
 * A text file with LF line endings, whatever it was saved with: Git for Windows checks files out
 * with CRLF by default, and editors on Windows keep or add it.
 */
export const readText = (path: string): string => toLf(readFileSync(path, 'utf-8'));

export const readTextAsync = async (path: string): Promise<string> => toLf(await readFile(path, 'utf-8'));

export const readTextIfExists = (path: string): string => (existsSync(path) ? readText(path) : '');

/** Flatten inline markdown (wikilinks, links, bold, italics, code) to plain text. */
export const stripMarkdown = (text: string): string =>
  text
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`]+)`/g, '$1');

/** Non-empty lines under a `## Heading` (prefix match, or a pattern over the whole line), until the next `##`, comments left out. */
export const linesUnder = (text: string, heading: string | RegExp): string[] => {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => (typeof heading === 'string' ? line.trim().startsWith(`## ${heading}`) : heading.test(line.trim())));
  const rest = start === -1 ? [] : lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).map((line) => line.trim()).filter((line) => line && !line.startsWith('<!--'));
};

/** First plain paragraph of a markdown file (frontmatter + headings skipped). */
export const firstParagraph = (file: string): string => {
  try {
    const body = readFileSync(file, 'utf-8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    const paragraph = body.split('\n').find((line) => line.trim() && !/^[#>\-*!|<\[]/.test(line.trim()));
    return paragraph ? stripMarkdown(paragraph.trim()) : '';
  } catch {
    return '';
  }
};

export const MARKDOWN_RE = /\.md$/;

/**
 * The folders directly in `dir`; none when it can't be read.
 */
export const listDirs = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

/**
 * The markdown files directly in `dir`, sorted by name; none when it can't be read.
 */
export const listMarkdown = (dir: string, exclude: (name: string) => boolean = () => false): string[] => {
  try {
    return readdirSync(dir)
      .filter((name) => MARKDOWN_RE.test(name) && !exclude(name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
};
