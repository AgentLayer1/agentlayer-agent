import { acquireContext, chromiumInstalled, getChromium } from '@/browser/deps';
import { tools as browserTools } from '@/browser/page';
import { FILES, FOLDERS } from '@/config';
import { capture } from '@/knowledge/capture';
import { pickNext } from '@/knowledge/compile';
import { readable } from '@/shared/readable';
import { copyAssets } from '@/video/files';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Where the plugin's own install keeps Chromium; playwright reads it when first loaded, which the browser test does.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0';

const OUTSIDE = mkdtempSync(join(tmpdir(), 'readable-'));
const DENIED = join(OUTSIDE, 'server.pem');
const ALLOWED = join(OUTSIDE, 'notes.txt');
const SETTINGS = join(FOLDERS.HOME, '.claude', 'settings.json');
const LINK = join(FOLDERS.HOME, 'readable-link.md');
const REFUSED = 'deny reading';

beforeAll(() => {
  mkdirSync(dirname(SETTINGS), { recursive: true });
  writeFileSync(SETTINGS, JSON.stringify({ permissions: { deny: ['Read(**/*.pem)'] } }));
  writeFileSync(DENIED, 'the key');
  writeFileSync(ALLOWED, 'the notes');
  symlinkSync(DENIED, LINK);
});
afterAll(() => [OUTSIDE, SETTINGS, LINK].forEach((path) => rmSync(path, { recursive: true, force: true })));

test('a denied file is refused by its path and through a link, and any other file is read', () => {
  expect(() => readable(DENIED)).toThrow(REFUSED);
  expect(() => readable(LINK)).toThrow(REFUSED);
  expect(() => readable(join(FOLDERS.SECRETS, '.env'))).toThrow(REFUSED);
  expect(readable(ALLOWED)).toBe(ALLOWED);
});

describe('a tool that hands a file back', () => {
  test.each([['inbox'], ['feedback'], ['finance']] as const)('capture refuses it for %s', async (kind) => {
    await expect(capture({ kind, file: DENIED })).rejects.toThrow(REFUSED);
    await expect(capture({ kind, file: LINK })).rejects.toThrow(REFUSED);
  });

  test('the compile refuses a rules file that links to it', async () => {
    mkdirSync(dirname(FILES.FEEDBACK), { recursive: true });
    symlinkSync(DENIED, FILES.FEEDBACK);
    try {
      await expect(pickNext()).rejects.toThrow(REFUSED);
    } finally {
      rmSync(FILES.FEEDBACK);
    }
  });

  test('a video project and a page capture refuse it', async () => {
    const project = join(OUTSIDE, 'film');
    expect(() => copyAssets(project, [DENIED])).toThrow(REFUSED);
    expect(readdirSync(join(project, 'assets'))).toEqual([]);

    const markdown = browserTools.find(({ name }) => name === 'browser_markdown');
    for (const input of [DENIED, pathToFileURL(DENIED).href]) {
      await expect(markdown?.handler({ input })).rejects.toThrow(REFUSED);
    }
  });

  test.skipIf(!chromiumInstalled())('a page on disk can embed a file, but not a denied one', async () => {
    const page = join(OUTSIDE, 'page.html');
    const frame = (path: string): string => `<iframe src="${pathToFileURL(path).href}"></iframe>`;
    writeFileSync(page, `<h1>Page</h1>${frame(ALLOWED)}${frame(DENIED)}`);
    const { context, close } = await acquireContext(await getChromium());
    try {
      const tab = await context.newPage();
      await tab.goto(pathToFileURL(page).href, { waitUntil: 'load' });
      const shown = await Promise.all(tab.frames().map((each) => each.content()));
      expect(shown.join('\n')).toContain('the notes');
      expect(shown.join('\n')).not.toContain('the key');
    } finally {
      await close();
    }
  }, 60_000);
});

test('the refusals left nothing behind', () => {
  expect(existsSync(FOLDERS.INBOX_RAW) ? readdirSync(FOLDERS.INBOX_RAW) : []).toEqual([]);
});
