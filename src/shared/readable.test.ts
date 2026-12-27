import { acquireContext, chromiumInstalled, getChromium, holdFilesToReadRules } from '@/browser/deps';
import { tools as browserTools } from '@/browser/page';
import { FILES, FOLDERS } from '@/config';
import { capture } from '@/knowledge/capture';
import { pickNext } from '@/knowledge/compile';
import { tools as mediaTools } from '@/media/tool';
import { exportSeed } from '@/seed/export';
import { readable } from '@/shared/readable';
import { tools as videoTools } from '@/video/tool';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Where the plugin's own install keeps Chromium; playwright reads it when first loaded, which the browser test does.
const BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0';

const OUTSIDE = mkdtempSync(join(tmpdir(), 'readable-'));
const DENIED = join(OUTSIDE, 'server.pem');
const ALLOWED = join(OUTSIDE, 'notes.txt');
const SETTINGS = join(FOLDERS.HOME, '.claude', 'settings.json');
const LINK = join(FOLDERS.HOME, 'readable-link.md');
const REFUSED = 'block the agent from reading';
// The operator's own settings add to the home's, so a rule of theirs would decide a case here.
const USER_CONFIG = process.env.CLAUDE_CONFIG_DIR;

beforeAll(() => {
  process.env.CLAUDE_CONFIG_DIR = OUTSIDE;
  mkdirSync(dirname(SETTINGS), { recursive: true });
  writeFileSync(SETTINGS, JSON.stringify({ permissions: { deny: ['Read(**/*.pem)'] } }));
  writeFileSync(DENIED, 'the key');
  writeFileSync(ALLOWED, 'the notes');
  symlinkSync(DENIED, LINK);
});
afterAll(() => {
  if (USER_CONFIG === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR;
  } else {
    process.env.CLAUDE_CONFIG_DIR = USER_CONFIG;
  }
  if (BROWSERS_PATH === undefined) {
    delete process.env.PLAYWRIGHT_BROWSERS_PATH;
  }
  [OUTSIDE, SETTINGS, LINK].forEach((path) => rmSync(path, { recursive: true, force: true }));
});

test('a denied file is refused by its path and through a link, and any other file is read', () => {
  expect(() => readable(DENIED)).toThrow(REFUSED);
  expect(() => readable(LINK)).toThrow(REFUSED);
  expect(() => readable(join(FOLDERS.SECRETS, '.env'))).toThrow(REFUSED);
  expect(readable(ALLOWED)).toBe(ALLOWED);
});

test('the path to open is the one that was checked, not one a link turns into another', () => {
  const inner = join(OUTSIDE, 'private', 'inner');
  mkdirSync(inner, { recursive: true });
  const link = join(FOLDERS.HOME, 'readable-folder-link');
  symlinkSync(inner, link, 'junction');
  try {
    expect(readable(`${link}/../notes.txt`)).toBe(join(FOLDERS.HOME, 'notes.txt'));
  } finally {
    rmSync(link);
  }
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

  test('the compile refuses it in an inbox that is a link', async () => {
    const inbox = join(OUTSIDE, 'inbox');
    mkdirSync(inbox);
    writeFileSync(join(inbox, 'key.pem'), 'the key');
    rmSync(FOLDERS.INBOX_RAW, { recursive: true, force: true });
    mkdirSync(dirname(FOLDERS.INBOX_RAW), { recursive: true });
    symlinkSync(inbox, FOLDERS.INBOX_RAW);
    try {
      await expect(pickNext()).rejects.toThrow(REFUSED);
    } finally {
      rmSync(FOLDERS.INBOX_RAW);
    }
  });

  test('a transcript, video frames and a seed bundle refuse it', async () => {
    const media = (name: string) => mediaTools.find((tool) => tool.name === name);
    await expect(media('media_transcribe')?.handler({ file: DENIED })).rejects.toThrow(REFUSED);
    await expect(media('video_frames')?.handler({ video: DENIED })).rejects.toThrow(REFUSED);

    const concept = join(FOLDERS.KNOWLEDGE, 'concepts', 'linked.md');
    mkdirSync(dirname(concept), { recursive: true });
    symlinkSync(DENIED, concept);
    try {
      expect(() => exportSeed({ include: ['knowledge/concepts/linked.md'], agentName: 'Scout', out: join(OUTSIDE, 'seed.zip') })).toThrow(REFUSED);
    } finally {
      rmSync(concept);
    }
  });

  test('a page capture refuses it', async () => {
    const markdown = browserTools.find(({ name }) => name === 'browser_markdown');
    for (const input of [DENIED, pathToFileURL(DENIED).href]) {
      await expect(markdown?.handler({ input })).rejects.toThrow(REFUSED);
    }
  });

  test.skipIf(!chromiumInstalled())('a recording refuses to step to it', async () => {
    const record = browserTools.find(({ name }) => name === 'browser_record');
    const steps = [{ kind: 'navigate', url: pathToFileURL(DENIED).href }];
    await expect(record?.handler({ input: ALLOWED, steps })).rejects.toThrow(REFUSED);
  }, 60_000);

  test('a video project with one refused asset leaves nothing, so a corrected one starts clean', async () => {
    const create = videoTools.find(({ name }) => name === 'video_new');
    const spec = { engine: 'film', dir: 'projects/acme/videos/launch', title: 'Launch', size: '16:9' };
    await expect(create?.handler({ ...spec, assets: [ALLOWED, DENIED] })).rejects.toThrow(REFUSED);
    expect(existsSync(join(FOLDERS.HOME, spec.dir))).toBe(false);
    await expect(create?.handler({ ...spec, assets: [ALLOWED] })).resolves.toMatchObject({ engine: 'film' });
    rmSync(join(FOLDERS.PROJECTS, 'acme'), { recursive: true, force: true });
  });

  test.skipIf(!chromiumInstalled())('a page on disk can embed a file, but not a denied one', async () => {
    const page = join(OUTSIDE, 'page.html');
    const frame = (path: string): string => `<iframe src="${pathToFileURL(path).href}"></iframe>`;
    writeFileSync(page, `<h1>Page</h1>${frame(ALLOWED)}${frame(DENIED)}`);
    const { context, close } = await acquireContext(await getChromium());
    try {
      await holdFilesToReadRules(context);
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
