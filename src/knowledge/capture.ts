/**
 * Universal capture — write any input (text, dropped file, fetched URL) into
 * the agent's raw tree for the next knowledge-compile to absorb.
 *
 * Two destinations, one entry surface:
 *   - `kind: 'inbox'` (default) — timestamped doc in `raw/inbox/`, compiled
 *     into concepts on the next compile run.
 *   - `kind: 'feedback'` — appends an entry to `raw/user/feedback.md`, the
 *     append-only operator-meta log compiled into memory/index.md → Learnings.
 *   - `kind: 'finance'` — copies a statement or export, byte for byte, into the
 *     finances project's `data/inbox/` for its import playbook; never compiled.
 *
 * Local-only, secret-redacted, atomic write, content-hash deduped. The
 * compile lifecycle is unchanged — capture is just a writer.
 */
import { FILES, FOLDERS, KNOWLEDGE } from '@/config';
import {
  keyedEntries,
  keyedHeader,
  NO_SESSION,
  normalizedWords,
  sameStatement,
  type StatementKey
} from '@/knowledge/feedback-keys';
import { hashBuffer, redactSecrets, splitFrontmatter } from '@/knowledge/utils';
import { isYouTubeLink } from '@/media/youtube';
import { nowISO, nowTimeCompact, todayDate } from '@/shared/date';
import { appendFile, copyFile, mkdir, rename, rm, writeFile } from '@/shared/home-files';
import { htmlToMarkdown, renderExtracted } from '@/shared/html-to-markdown';
import { unusedPath } from '@/shared/paths';
import { readable } from '@/shared/readable';
import { serialQueue } from '@/shared/serial';
import { slugify } from '@/shared/text';
import { existsSync, statSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';
import { fetchSignal } from '@/shared/call-signal';
import { yamlScalar } from '@/shared/yaml';

export type CaptureKind = 'inbox' | 'feedback' | 'finance';

const MAX_FINANCE_FILE_BYTES = 25 * 1024 * 1024;

export interface CaptureOpts {
  text?: string;
  file?: string;
  url?: string;
  kind?: CaptureKind;
  title?: string;
  label?: string;
  /**
   * Feedback only: the operator's own words. Keys the entry, so one statement is recorded once.
   */
  quote?: string;
  /**
   * Feedback only, with `quote`: the session the words were said in, and that session's date.
   */
  session?: string;
  date?: string;
}

export interface CaptureResult {
  ok: true;
  kind: CaptureKind;
  path: string;
  relPath: string;
  bytes: number;
  duplicate: boolean;
}

async function fetchUrl(url: string): Promise<{ content: string; sourceHint: string }> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; agentlayer-capture/1.0)',
        Accept: 'text/html,text/markdown,text/plain;q=0.9,*/*;q=0.5'
      },
      redirect: 'follow',
      signal: fetchSignal()
    });
  } catch (err) {
    throw new Error(`Fetch failed: ${url} — ${(err as Error).message}`);
  }
  if (!res.ok) throw new Error(`Fetch ${url} → HTTP ${res.status}`);
  const contentType = res.headers.get('content-type') ?? '';
  const raw = await res.text();
  if (raw.length > KNOWLEDGE.MAX_URL_FETCH_BYTES) {
    throw new Error(`Response too large (${raw.length} > ${KNOWLEDGE.MAX_URL_FETCH_BYTES} bytes): ${url}`);
  }
  const isHtml = /html/i.test(contentType);
  const content = isHtml ? renderExtracted(await htmlToMarkdown(raw)) : raw;
  if (content.length > KNOWLEDGE.MAX_TEXT_FILE_BYTES) {
    throw new Error(`Sanitized content too large (${content.length} > ${KNOWLEDGE.MAX_TEXT_FILE_BYTES} bytes): ${url}`);
  }
  return { content, sourceHint: `url:${url}` };
}

async function resolveContent(opts: CaptureOpts): Promise<{ content: string; sourceHint: string }> {
  if (opts.text && opts.text.trim()) {
    return { content: opts.text, sourceHint: 'text' };
  }
  if (opts.url) {
    if (isYouTubeLink(opts.url)) {
      throw new Error(
        "A YouTube link captures as the page without its talk: use the media skill's remember playbook, which gets the transcript through media_fetch and captures that."
      );
    }
    return fetchUrl(opts.url);
  }
  if (opts.file) {
    const abs = readable(resolve(opts.file));
    if (!existsSync(abs)) throw new Error(`File not found: ${opts.file}`);
    const stat = statSync(abs);
    if (stat.size > KNOWLEDGE.MAX_TEXT_FILE_BYTES) {
      throw new Error(`File too large (${stat.size} > ${KNOWLEDGE.MAX_TEXT_FILE_BYTES} bytes): ${opts.file}`);
    }
    const content = await readFile(abs, 'utf-8');
    return { content, sourceHint: `file:${basename(abs)}` };
  }
  throw new Error('No content — provide text, url, or file');
}

function deriveSlug(content: string, title?: string): string {
  if (title && title.trim()) {
    const fromTitle = slugify(title);
    if (fromTitle) return fromTitle;
  }
  const firstLine = content.trim().split('\n')[0];
  return slugify(firstLine) || 'capture';
}

function buildFrontmatter(opts: CaptureOpts, sourceHint: string): string {
  const lines = ['---', `captured: ${nowISO()}`, `source: ${yamlScalar(sourceHint)}`];
  if (opts.title) lines.push(`title: ${yamlScalar(opts.title)}`);
  if (opts.label) lines.push(`label: ${yamlScalar(opts.label)}`);
  lines.push('---', '');
  return lines.join('\n');
}

function homeRelative(abs: string): string {
  return relative(FOLDERS.HOME, abs);
}

async function findDuplicate(contentHash: string): Promise<string | null> {
  for (const dir of [FOLDERS.INBOX_RAW, FOLDERS.INBOX_ARCHIVE]) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith('.md')) continue;
      const abs = resolve(dir, name);
      const buf = await readFile(abs, 'utf-8');
      const { body } = splitFrontmatter(buf);
      if (hashBuffer(body) === contentHash) return abs;
    }
  }
  return null;
}

/**
 * Writes `body` under the first free name at `path`, and returns that name. Its temp file claims the name, so two
 * sessions capturing in the same second never write over each other.
 */
const writeUnused = async (path: string, body: string, attempt = 1): Promise<string> => {
  const target = unusedPath(path, attempt);
  const temp = `${target}.tmp`;
  const isClaimed = await writeFile(temp, body, { encoding: 'utf-8', flag: 'wx' }).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        return false;
      }
      throw error;
    }
  );
  // Another session can have finished with this name between the look and the claim.
  if (isClaimed && !existsSync(target)) {
    await rename(temp, target);
    return target;
  }
  if (isClaimed) {
    await rm(temp);
  }
  return writeUnused(path, body, attempt + 1);
};

async function captureToInbox(opts: CaptureOpts, content: string, sourceHint: string): Promise<CaptureResult> {
  const redacted = redactSecrets(content);
  const contentBody = redacted + (redacted.endsWith('\n') ? '' : '\n');

  // Dedupe on the redacted CONTENT (post-frontmatter) so re-captures of
  // identical input short-circuit regardless of capture timestamp or attached
  // title/label. findDuplicate strips frontmatter from existing files for the
  // same canonical comparison.
  const contentHash = hashBuffer(contentBody);
  const existing = await findDuplicate(contentHash);
  if (existing) {
    const buf = await readFile(existing);
    return {
      ok: true,
      kind: 'inbox',
      path: existing,
      relPath: homeRelative(existing),
      bytes: buf.length,
      duplicate: true
    };
  }

  await mkdir(FOLDERS.INBOX_RAW, { recursive: true });
  const ts = `${todayDate()}-${nowTimeCompact()}`;
  const slug = deriveSlug(redacted, opts.title);
  const body = buildFrontmatter(opts, sourceHint) + contentBody;
  const finalPath = await writeUnused(resolve(FOLDERS.INBOX_RAW, `${ts}-${slug}.md`), body);

  return {
    ok: true,
    kind: 'inbox',
    path: finalPath,
    relPath: homeRelative(finalPath),
    bytes: body.length,
    duplicate: false
  };
}

const statementKey = (opts: CaptureOpts, quote: string): StatementKey => {
  if (opts.session !== undefined && !/^[0-9a-fA-F-]{8,}$/.test(opts.session)) {
    throw new Error(`Not a session id: ${opts.session}`);
  }
  if (opts.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) {
    throw new Error(`Not a YYYY-MM-DD date: ${opts.date}`);
  }
  return {
    day: opts.date ?? todayDate(),
    session: opts.session ?? NO_SESSION,
    hash: hashBuffer(normalizedWords(quote))
  };
};

async function captureToFeedback(opts: CaptureOpts, content: string): Promise<CaptureResult> {
  const redacted = redactSecrets(content).trim();
  if (!redacted) throw new Error('Empty feedback content after redaction');
  const quote = opts.quote ? redactSecrets(opts.quote).trim() : '';
  if (!quote && (opts.session !== undefined || opts.date !== undefined)) {
    throw new Error("session and date key a quote: pass the operator's words in quote");
  }

  const key = quote ? statementKey(opts, quote) : null;
  const recorded = key && existsSync(FILES.FEEDBACK) ? keyedEntries(await readFile(FILES.FEEDBACK, 'utf-8')) : [];
  if (key && recorded.some((entry) => sameStatement(entry, key))) {
    return {
      ok: true,
      kind: 'feedback',
      path: FILES.FEEDBACK,
      relPath: homeRelative(FILES.FEEDBACK),
      bytes: 0,
      duplicate: true
    };
  }

  const label = opts.label ?? '';
  const header = key ? keyedHeader(key, label) : `## ${nowISO()}${label ? ` — ${label}` : ''}`;
  const quoted = quote ? `${quote.replace(/^/gm, '> ')}\n\n` : '';
  const entry = `\n\n---\n\n${header}\n\n${quoted}${redacted}\n`;

  await mkdir(FOLDERS.USER_RAW, { recursive: true });
  if (!existsSync(FILES.FEEDBACK)) {
    await writeFile(
      FILES.FEEDBACK,
      '# Feedback\n\nAppend-only correction + reaction log. Compiled into `memory/index.md` → `## Learnings`.\n',
      'utf-8'
    );
  }
  await appendFile(FILES.FEEDBACK, entry, 'utf-8');

  return {
    ok: true,
    kind: 'feedback',
    path: FILES.FEEDBACK,
    relPath: homeRelative(FILES.FEEDBACK),
    bytes: entry.length,
    duplicate: false
  };
}

// Parallel tool calls reach the server together, so entries are written one at a time: a second copy must find the first
// when it looks for a duplicate, and a second note the name the first one took.
const nextWrite = serialQueue();

/**
 * A statement or export copied into the finances inbox as it is: no text decoding and no redaction, which would
 * corrupt a PDF or a workbook. A file already waiting there is reported as a duplicate (the import
 * catches one already imported); the original is never moved.
 */
async function captureToFinance(opts: CaptureOpts): Promise<CaptureResult> {
  if (!opts.file) {
    throw new Error('kind "finance" takes a file: the statement or export to import');
  }
  const source = readable(resolve(opts.file));
  if (!existsSync(source)) {
    throw new Error(`File not found: ${opts.file}`);
  }
  const size = statSync(source).size;
  if (size > MAX_FINANCE_FILE_BYTES) {
    throw new Error(`File too large (${size} > ${MAX_FINANCE_FILE_BYTES} bytes): ${opts.file}`);
  }
  const bytes = await readFile(source);
  const hash = hashBuffer(bytes);
  const inbox = join(FOLDERS.PROJECTS, 'finances', 'data', 'inbox');
  await mkdir(inbox, { recursive: true });
  const waiting = await Promise.all(
    (await readdir(inbox, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(inbox, entry.name))
      .map(async (path) => ({ path, hash: hashBuffer(await readFile(path)) }))
  );
  const twin = waiting.find((entry) => entry.hash === hash)?.path;
  if (twin) {
    return { ok: true, kind: 'finance', path: twin, relPath: homeRelative(twin), bytes: size, duplicate: true };
  }
  const name = basename(source);
  const target = existsSync(join(inbox, name))
    ? join(inbox, `${basename(name, extname(name))}-${hash.slice(0, 6)}${extname(name)}`)
    : join(inbox, name);
  await copyFile(source, target);
  return { ok: true, kind: 'finance', path: target, relPath: homeRelative(target), bytes: size, duplicate: false };
}

export async function capture(opts: CaptureOpts): Promise<CaptureResult> {
  const kind: CaptureKind = opts.kind ?? 'inbox';
  if (kind === 'finance') return captureToFinance(opts);
  const { content, sourceHint } = await resolveContent(opts);
  return nextWrite(() => (kind === 'feedback' ? captureToFeedback(opts, content) : captureToInbox(opts, content, sourceHint)));
}
