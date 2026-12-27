import { BROWSER } from '@/config';
import { stampedPath } from '@/media/files';
import { acquireContext, getChromium, holdFilesToReadRules } from '@/browser/deps';
import { fetchSignal } from '@/shared/call-signal';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFile, writeFileSync } from '@/shared/home-files';
import { htmlToMarkdown, renderExtracted } from '@/shared/html-to-markdown';
import { log } from '@/shared/log';
import { pdfText } from '@/shared/pdf-text';
import { readable } from '@/shared/readable';
import { clip } from '@/shared/text';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { untrusted } from '@/shared/untrusted';
import { marked } from 'marked';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Page } from 'playwright';
import { z } from 'zod';

const SELECTOR = z.string().describe('Playwright selector: CSS, `text=Save`, or `role=tab[name="Amount"]`');

// A plain union of one-value enums, so every host sees `anyOf` and `enum` rather than `oneOf` and `const`.
const StepSchema = z.union([
  z.object({ kind: z.enum(['navigate']), url: z.string() }),
  z.object({ kind: z.enum(['scroll']), pixels: z.number().int() }),
  z.object({ kind: z.enum(['wait']), ms: z.number().int() }),
  z.object({ kind: z.enum(['click']), selector: SELECTOR }),
  z.object({ kind: z.enum(['hover']), selector: SELECTOR }),
  z.object({ kind: z.enum(['type']), selector: SELECTOR, text: z.string() }),
  z.object({
    kind: z.enum(['press']),
    key: z.string().describe('A key or chord: Enter, Tab, Escape, Meta+A'),
    selector: SELECTOR.optional()
  }),
  z.object({ kind: z.enum(['screenshot']), name: z.string().optional(), fullPage: z.boolean().optional() })
]);

type Step = z.infer<typeof StepSchema>;

// A selector that never matches fails its step in seconds, while a page load keeps Playwright's own 30s.
const ACTION_TIMEOUT_MS = 10_000;
const NAVIGATION_TIMEOUT_MS = 30_000;

const INLINE_DEFAULT_CHARS = 20_000;

/**
 * A captured page handed back as text: cut to `maxChars` with the cut said, and wrapped as untrusted.
 */
export const inlinePage = (label: string, markdown: string, maxChars = INLINE_DEFAULT_CHARS): string =>
  untrusted(label, clip(markdown, maxChars));

function captureFilename(action: string, ext: string, name?: string): string {
  mkdirSync(BROWSER.CAPTURES_DIR, { recursive: true });
  return `${stampedPath(BROWSER.CAPTURES_DIR, name ?? action)}.${ext}`;
}

const PDF_EXT = /\.pdf$/i;
const WEB_URL = /^https?:\/\//i;

// Loopback, private, link-local (cloud metadata) and unspecified IPv4 ranges. The URL parser has already turned
// spellings like 2130706433 or 0x7f.1 into dotted form.
const PRIVATE_V4 = [/^0\./, /^127\./, /^10\./, /^169\.254\./, /^192\.168\./, /^172\.(?:1[6-9]|2\d|3[01])\./];

/** Whether a URL names a host on the public web by its spelling, before any name is looked up. */
const isPublicWeb = (url: string): boolean => {
  const host = URL.parse(url)?.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || /\.(?:localhost|local|internal)$/.test(host)) {
    return false;
  }
  if (host.includes(':')) {
    return !(host === '::' || host === '::1' || /^f[cd]|^fe[89ab]|^::ffff:/.test(host));
  }
  return !PRIVATE_V4.some((range) => range.test(host));
};

// Where a URL's host is: every address it resolves to on the public web, any of them on this machine or its network,
// or no address at all (a dead name, or DNS down), which is no proof of either.
const reachOf = async (url: string): Promise<'public' | 'private' | 'unresolved'> => {
  if (!isPublicWeb(url)) {
    return 'private';
  }
  const host = URL.parse(url)?.hostname.replace(/^\[|\]$/g, '') ?? '';
  const addresses = await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) {
    return 'unresolved';
  }
  return addresses.every(({ address, family }) => isPublicWeb(family === 6 ? `http://[${address}]/` : `http://${address}/`))
    ? 'public'
    : 'private';
};

/**
 * Whether a URL's host is on the public web and every address it resolves to is too, so a public-looking name that
 * points at this machine or its network is caught. An address resolves to itself.
 */
export const resolvesToPublicWeb = async (url: string): Promise<boolean> => (await reachOf(url)) === 'public';

export const assertPublicWeb = async (url: string, tool = 'web_read'): Promise<void> => {
  const reach = await reachOf(url);
  if (reach === 'unresolved') {
    throw new Error(`${tool} couldn't find ${url}: its name resolves to no address`);
  }
  if (reach === 'private') {
    throw new Error(`${tool} reads the public web only, and ${url} is on this machine or its local network`);
  }
};

const WAIT_UNTIL = ['load', 'networkidle', 'domcontentloaded'] as const;
type WaitUntil = (typeof WAIT_UNTIL)[number];

/** A PDF's text: a local file read in place, a remote one fetched into a temporary file that is gone after. */
const pdfMarkdown = async (target: NormalizedInput, publicOnly: boolean): Promise<string> => {
  if (target.filePath) {
    return pdfText(target.filePath);
  }
  const response = await fetch(target.url, { signal: fetchSignal() });
  // A redirect can land anywhere: where it landed decides, before any of it is read.
  if (publicOnly) {
    await assertPublicWeb(response.url);
  }
  if (!response.ok) {
    throw new Error(`fetching ${target.url} returned HTTP ${response.status}`);
  }
  const folder = mkdtempSync(join(tmpdir(), 'web-pdf-'));
  try {
    const file = join(folder, 'source.pdf');
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    return `Source: ${target.url}\n\n${await pdfText(file)}`;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

/**
 * A page's readable text as markdown: a PDF through pdftotext, anything else rendered in Chromium so client-side
 * content hydrates, then extracted with Readability. With `publicOnly`, nothing it fetches or lands on may be this
 * machine or its network.
 */
const readMarkdown = async (target: NormalizedInput, waitUntil: WaitUntil = 'networkidle', publicOnly = false): Promise<string> => {
  if (PDF_EXT.test(target.filePath ?? new URL(target.url).pathname)) {
    return pdfMarkdown(target, publicOnly);
  }
  const { context, close } = await acquireContext(await getChromium());
  try {
    if (target.isFile) {
      await holdFilesToReadRules(context);
    }
    if (publicOnly) {
      // Every request the page makes, its own scripts' included, stays on the public web.
      await context.route('**/*', async (route) => {
        if (await resolvesToPublicWeb(route.request().url())) {
          await route.continue();
        } else {
          await route.abort('blockedbyclient');
        }
      });
    }
    const page = await context.newPage();
    const opened = await page.goto(target.url, { waitUntil }).then(
      () => 'page' as const,
      (error: unknown) => {
        // A link that downloads a file instead of showing a page is read as the PDF it almost always is.
        if (error instanceof Error && error.message.includes('Download is starting')) {
          return 'download' as const;
        }
        // A page whose ads and trackers never go quiet has still loaded its text.
        if (error instanceof Error && error.name === 'TimeoutError' && page.url() !== 'about:blank') {
          return 'page' as const;
        }
        throw error;
      }
    );
    if (opened === 'download') {
      return pdfMarkdown(target, publicOnly);
    }
    // The route sees a navigation's first URL only, not where its redirects end.
    if (publicOnly) {
      await assertPublicWeb(page.url());
    }
    const extracted = await htmlToMarkdown(await page.content());
    return (target.isFile ? '' : `Source: ${target.url}\n\n`) + renderExtracted(extracted);
  } finally {
    await close();
  }
};

interface NormalizedInput {
  url: string;
  isFile: boolean;
  /** Absolute filesystem path if input pointed to a local file, else null. */
  filePath: string | null;
}

function normalizeInput(input: string): NormalizedInput {
  if (WEB_URL.test(input)) return { url: input, isFile: false, filePath: null };
  if (input.startsWith('file://')) {
    return { url: input, isFile: true, filePath: readable(fileURLToPath(input)) };
  }
  const filePath = readable(isAbsolute(input) ? input : resolve(process.cwd(), input));
  return { url: pathToFileURL(filePath).href, isFile: true, filePath };
}

const MARKDOWN_CSS = `
  body { font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif; max-width: 760px; margin: 2.5rem auto; padding: 0 1.5rem; color: #1f2328; }
  h1, h2, h3, h4, h5, h6 { color: #0d1117; margin-top: 1.6em; margin-bottom: .5em; line-height: 1.25; }
  h1 { font-size: 2em; border-bottom: 1px solid #d8dee4; padding-bottom: .3em; }
  h2 { font-size: 1.5em; border-bottom: 1px solid #eaeef2; padding-bottom: .25em; }
  p { margin: .6em 0; }
  a { color: #0969da; text-decoration: none; }
  a:hover { text-decoration: underline; }
  code { background: #f6f8fa; padding: 2px 5px; border-radius: 4px; font: 0.88em ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
  pre { background: #f6f8fa; padding: 1em; border-radius: 6px; overflow-x: auto; line-height: 1.45; }
  pre code { background: transparent; padding: 0; font-size: 0.85em; }
  pre.mermaid { background: transparent; padding: 0; display: flex; justify-content: center; }
  pre.mermaid svg { max-width: 100%; height: auto; }
  blockquote { border-left: 4px solid #d0d7de; color: #59636e; margin: 1em 0; padding: .2em 1em; }
  table { border-collapse: collapse; margin: 1em 0; width: 100%; }
  th, td { border: 1px solid #d0d7de; padding: .5em .8em; text-align: left; }
  th { background: #f6f8fa; font-weight: 600; }
  hr { border: none; border-top: 1px solid #d8dee4; margin: 2em 0; }
  ul, ol { padding-left: 1.5em; }
  li { margin: .25em 0; }
  img { max-width: 100%; }
`;

// Loaded inside the playwright page via ESM CDN — runs mermaid.run() on any
// <pre class="mermaid"> blocks, then flips window.__renderDone so loadInto()
// knows it's safe to capture.
const MERMAID_BOOTSTRAP = `
<script type="module">
  try {
    const { default: mermaid } = await import('https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs');
    mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'loose' });
    if (document.querySelector('pre.mermaid')) {
      await mermaid.run({ querySelector: 'pre.mermaid' });
    }
  } catch (err) {
    console.error('[mermaid] render failed:', err);
  } finally {
    window.__renderDone = true;
  }
</script>
`;

// Decode HTML entities that marked inserts inside code blocks. Mermaid needs
// the raw source (with `>`, `&`, etc.) — without this, arrows render as `&gt;`.
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

const MERMAID_BLOCK_RE = /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g;

interface RenderedMarkdown {
  html: string;
  hasMermaid: boolean;
}

async function renderMarkdownFile(filePath: string): Promise<RenderedMarkdown> {
  const md = await readFile(filePath, 'utf-8');
  const raw = await marked.parse(md);
  let hasMermaid = false;
  const body = raw.replace(MERMAID_BLOCK_RE, (_match: string, code: string) => {
    hasMermaid = true;
    return `<pre class="mermaid">${decodeEntities(code)}</pre>`;
  });
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${filePath}</title><style>${MARKDOWN_CSS}</style></head><body>${body}${hasMermaid ? MERMAID_BOOTSTRAP : ''}</body></html>`;
  return { html, hasMermaid };
}

const MARKDOWN_EXT = /\.(md|markdown|mdown|mkdn)$/i;

async function loadInto(page: Page, target: NormalizedInput): Promise<void> {
  if (target.isFile) {
    await holdFilesToReadRules(page.context());
  }
  if (target.isFile && target.filePath && MARKDOWN_EXT.test(target.filePath)) {
    const { html, hasMermaid } = await renderMarkdownFile(target.filePath);
    await page.setContent(html, { waitUntil: 'load' });
    if (hasMermaid) {
      // Wait until the bootstrap script flips the flag. 15s ceiling — past
      // that, capture what we have so a slow CDN doesn't hang the tool.
      try {
        await page.waitForFunction(() => (globalThis as { __renderDone?: boolean }).__renderDone === true, {
          timeout: BROWSER.RENDER_TIMEOUT_MS
        });
      } catch {
        log.info('mermaid render timeout — capturing anyway');
      }
    }
    return;
  }
  await page.goto(target.url, { waitUntil: 'load' });
  await waitForDiagrams(page);
}

// Explainer and PR report pages draw Mermaid and highlight code after `load`; they hold __renderDone at false
// until both have finished or failed, so a page that never sets it is captured at once.
async function waitForDiagrams(page: Page): Promise<void> {
  try {
    await page.waitForFunction(() => (globalThis as { __renderDone?: boolean }).__renderDone !== false, {
      timeout: BROWSER.RENDER_TIMEOUT_MS
    });
  } catch {
    log.info('diagram render timeout — capturing anyway');
  }
}

/** Runs one step; a screenshot step returns the PNG it wrote. */
async function runStep(page: Page, step: Step): Promise<string | undefined> {
  switch (step.kind) {
    case 'navigate':
      await loadInto(page, normalizeInput(step.url));
      return;
    case 'scroll':
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await page.evaluate((px: number) => (globalThis as any).window.scrollBy(0, px), step.pixels);
      return;
    case 'wait':
      await page.waitForTimeout(step.ms);
      return;
    case 'click':
      await page.locator(step.selector).click();
      return;
    case 'hover':
      await page.locator(step.selector).hover();
      return;
    case 'type':
      await page.locator(step.selector).fill(step.text);
      return;
    case 'press':
      await (step.selector ? page.locator(step.selector).press(step.key) : page.keyboard.press(step.key));
      return;
    case 'screenshot': {
      const path = captureFilename('record-shot', 'png', step.name);
      await page.screenshot({ path, fullPage: step.fullPage ?? false });
      return path;
    }
  }
}

export const tools: ToolDef[] = [
  defineTool({
    name: 'browser_screenshot',
    description:
      'Capture a PNG screenshot of a URL or local HTML/MD file. Requires the Browser pack installed (playwright + chromium).',
    inputSchema: {
      input: z.string().describe('URL, file:// URL, or absolute/relative path'),
      name: z.string().optional().describe('Optional output filename hint'),
      fullPage: z.boolean().optional().describe('Capture full scrolling page'),
      css: z
        .string()
        .optional()
        .describe(
          'Extra CSS injected after load, before capture — e.g. ".sticky{position:static!important}" to unstick sticky headers, which repeat down full-page shots (Chromium captureBeyondViewport glitch)'
        )
    },
    handler: async ({ input, name, fullPage, css }) => {
      const chromium = await getChromium();
      const target = normalizeInput(input);
      const outPath = captureFilename('screenshot', 'png', name);
      const { context, close } = await acquireContext(chromium);
      try {
        const page = await context.newPage();
        await loadInto(page, target);
        if (css) {
          await page.addStyleTag({ content: css });
        }
        await page.screenshot({ path: outPath, fullPage: fullPage ?? false });
        log.info(`screenshot -> ${outPath}`);
      } finally {
        await close();
      }
      return { path: outPath };
    }
  }),
  defineTool({
    name: 'browser_pdf',
    description: 'Render a URL or local file (HTML or Markdown) to PDF. Requires the Browser pack installed.',
    inputSchema: {
      input: z.string(),
      name: z.string().optional(),
      css: z.string().optional().describe('Extra CSS injected after load, before rendering')
    },
    handler: async ({ input, name, css }) => {
      const chromium = await getChromium();
      const target = normalizeInput(input);
      const outPath = captureFilename('pdf', 'pdf', name);
      const { context, close } = await acquireContext(chromium);
      try {
        const page = await context.newPage();
        await loadInto(page, target);
        if (css) {
          await page.addStyleTag({ content: css });
        }
        await page.pdf({ path: outPath, format: BROWSER.PDF_FORMAT });
        log.info(`pdf -> ${outPath}`);
      } finally {
        await close();
      }
      return { path: outPath };
    }
  }),
  defineTool({
    name: 'browser_markdown',
    description:
      'Render a URL or local file in chromium so JS-rendered content hydrates, then extract the article body via Mozilla Readability and convert to Markdown. Output saved to reports/captures/<ts>-<name>.md. A PDF (a .pdf link or a link that downloads one) is read as text through pdftotext. Use this for SPAs / Next.js / React sites where raw fetch() misses client-rendered sections; to read a public page back as text, use web_read. Requires the Browser pack installed.',
    inputSchema: {
      input: z.string().describe('URL, file:// URL, or absolute/relative path'),
      name: z.string().optional().describe('Optional output filename hint'),
      waitUntil: z
        .enum(WAIT_UNTIL)
        .optional()
        .describe('Page load condition (default: networkidle — waits for JS/XHR to settle)')
    },
    handler: async ({ input, name, waitUntil }) => {
      const target = normalizeInput(input);
      const outPath = captureFilename('markdown', 'md', name);
      // A local markdown file is already markdown.
      const markdown =
        target.filePath && MARKDOWN_EXT.test(target.filePath)
          ? await readFile(target.filePath, 'utf-8')
          : await readMarkdown(target, waitUntil);
      await writeFile(outPath, markdown, 'utf-8');
      log.info(`markdown -> ${outPath}`);
      return { path: outPath };
    }
  }),
  defineTool({
    name: 'web_read',
    description:
      'Read one public web page or PDF and hand its text back, wrapped as an untrusted source, quotes intact. Only http(s) URLs on the public web (never localhost or a private address); nothing is saved. The reader for agents that work only on the public web (research readers, the scout, ask). A YouTube page has no transcript in its text: media_fetch gets that. Requires the Browser pack installed.',
    inputSchema: {
      url: z
        .string()
        .regex(WEB_URL, 'an http or https URL')
        .refine(isPublicWeb, 'a public web address, not this machine or its local network')
        .describe('The page or PDF to read'),
      max_chars: z
        .number()
        .int()
        .min(1_000)
        .max(100_000)
        .optional()
        .describe(`Where the text is cut (default ${INLINE_DEFAULT_CHARS})`)
    },
    // Built as a web target outright, never through normalizeInput, so no URL the schema lets in can become a file path.
    handler: async ({ url, max_chars }) => {
      await assertPublicWeb(url);
      return inlinePage(`page:${url}`, await readMarkdown({ url, isFile: false, filePath: null }, 'networkidle', true), max_chars);
    }
  }),
  defineTool({
    name: 'browser_record',
    description:
      'Drive a headless browser through steps (navigate, scroll, wait, click, hover, type, press, screenshot) and return a video, plus a PNG per screenshot step. Use it to click through a page and look at the result. A fresh browser with no logins: a flow that needs your session is browser_flows, or browser_home_flow for one the home keeps. Requires the Browser pack installed.',
    inputSchema: {
      input: z.string().describe('Starting URL, file:// URL, or absolute/relative path'),
      steps: z.array(StepSchema),
      name: z.string().optional(),
      viewport: z.object({ width: z.number().int(), height: z.number().int() }).optional()
    },
    handler: async ({ input, steps, name, viewport }) => {
      const chromium = await getChromium();
      const videoDir = stampedPath(BROWSER.CAPTURES_DIR, `${name ?? 'record'}-tmp`);
      mkdirSync(videoDir, { recursive: true });
      const { context, close } = await acquireContext(chromium, {
        recordVideo: { dir: videoDir, size: viewport },
        viewport: viewport ?? null
      });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(ACTION_TIMEOUT_MS);
        page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
        await loadInto(page, normalizeInput(input));
        const screenshots: string[] = [];
        for (const [index, step] of steps.entries()) {
          const shot = await runStep(page, step).catch((error: unknown) => {
            throw new Error(`step ${index + 1} (${step.kind}) failed: ${error instanceof Error ? error.message : String(error)}`);
          });
          if (shot) {
            screenshots.push(shot);
          }
        }
        const video = page.video();
        await context.close();
        if (!video) {
          throw new Error(
            'Recording failed: page.video() returned null (recordVideo may have been disabled by the browser).'
          );
        }
        const outPath = captureFilename('record', 'webm', name);
        await video.saveAs(outPath);
        await video.delete();
        try {
          rmdirSync(videoDir);
        } catch {
          // dir may not be empty if playwright wrote ancillary files; harmless
        }
        log.info(`record -> ${outPath}`);
        return screenshots.length > 0 ? { path: outPath, screenshots } : { path: outPath };
      } finally {
        await close();
      }
    }
  })
];
