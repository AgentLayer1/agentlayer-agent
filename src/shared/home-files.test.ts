import { FILES, FOLDERS } from '@/config';
import { capture } from '@/knowledge/capture';
import { startPrompt } from '@/sessions/launch';
import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from '@/shared/home-files';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { writeFileAtomic } from '@/shared/utils';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const HOME = FOLDERS.HOME;
const OUTSIDE = fs.mkdtempSync(join(tmpdir(), 'home-files-'));
const SETTINGS = join(HOME, '.claude', 'settings.json');
const SCRATCH = join(HOME, 'link-tests');
const LEFT_ALONE = 'the operator’s own';

const link = (target: string, at: string): string => {
  fs.mkdirSync(dirname(at), { recursive: true });
  fs.rmSync(at, { recursive: true, force: true });
  fs.symlinkSync(target, at);
  return at;
};
const outsideFile = (name: string): string => {
  const path = join(OUTSIDE, name);
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, LEFT_ALONE);
  return path;
};
const read = (path: string): string => fs.readFileSync(path, 'utf-8');
const grant = (folders: readonly string[]): void => {
  fs.mkdirSync(dirname(SETTINGS), { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify({ sandbox: { filesystem: { allowWrite: folders } } }));
};

beforeEach(() => {
  fs.rmSync(SETTINGS, { force: true });
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(SCRATCH, { recursive: true });
});
afterAll(() => {
  [OUTSIDE, SCRATCH, FILES.FEEDBACK, FOLDERS.PROMPTS].forEach((path) => fs.rmSync(path, { recursive: true, force: true }));
  fs.rmSync(SETTINGS, { force: true });
});

describe('a link in the home never carries a write out of it', () => {
  test.each([
    ['written', (path: string) => writeFileSync(path, 'agent')],
    ['appended to', (path: string) => appendFileSync(path, 'agent')],
    ['written atomically', (path: string) => writeFileAtomic(path, 'agent')]
  ])('a linked file is not %s', (_how, write) => {
    const file = outsideFile('profile');
    expect(() => write(link(file, join(SCRATCH, 'note.md')))).toThrow('leads to');
    expect(read(file)).toBe(LEFT_ALONE);
  });

  test('a link to a file that doesn’t exist yet creates nothing', () => {
    const file = join(OUTSIDE, 'not-there');
    expect(() => writeFileSync(link(file, join(SCRATCH, 'note.md')), 'agent')).toThrow('leads to');
    expect(fs.existsSync(file)).toBe(false);
  });

  test('nothing in a linked folder is made, replaced or deleted', () => {
    const file = outsideFile('photos/one.jpg');
    const folder = link(dirname(file), join(SCRATCH, 'photos'));
    fs.writeFileSync(join(SCRATCH, 'own.jpg'), 'agent');
    [
      () => mkdirSync(join(folder, 'new')),
      () => writeFileSync(join(folder, 'two.jpg'), 'agent'),
      () => renameSync(join(SCRATCH, 'own.jpg'), join(folder, 'one.jpg')),
      () => rmSync(join(folder, 'one.jpg'), { force: true })
    ].forEach((change) => expect(change).toThrow('leads to'));
    expect(fs.readdirSync(dirname(file))).toEqual(['one.jpg']);
    expect(read(file)).toBe(LEFT_ALONE);
  });

  test('saving a rule and starting a session leave what their linked paths lead to', async () => {
    const profile = outsideFile('profile');
    link(profile, FILES.FEEDBACK);
    await expect(capture({ kind: 'feedback', text: 'echo agent' })).rejects.toThrow('leads to');
    expect(read(profile)).toBe(LEFT_ALONE);

    const old = outsideFile('old/letter.txt');
    fs.utimesSync(old, 1, 1);
    link(dirname(old), FOLDERS.PROMPTS);
    const started = startPrompt({ id: 'p-1', prompt: 'hello' }, { home: HOME, adapters: [], env: {}, now: new Date() }, undefined);
    expect(started).toHaveProperty('error');
    expect(fs.readdirSync(dirname(old))).toEqual(['letter.txt']);
  });

  test('a link can’t reach a hidden part of the home either', () => {
    grant([]);
    const settings = read(SETTINGS);
    expect(() => appendFileSync(link(SETTINGS, join(SCRATCH, 'note.md')), 'agent')).toThrow('leads to');
    expect(read(SETTINGS)).toBe(settings);
  });
});

describe('what still works', () => {
  test('a link to elsewhere in the home, and a link deleted or replaced as itself', () => {
    const file = join(SCRATCH, 'real.md');
    fs.writeFileSync(file, 'before');
    writeFileSync(link(file, join(SCRATCH, 'alias.md')), 'after');
    expect(read(file)).toBe('after');

    const outside = outsideFile('kept');
    rmSync(link(outside, join(SCRATCH, 'gone.md')));
    expect(fs.existsSync(join(SCRATCH, 'gone.md'))).toBe(false);
    expect(read(outside)).toBe(LEFT_ALONE);
  });

  test('an exclusive create says a link is already there, and never follows it', () => {
    const file = join(OUTSIDE, 'never-made');
    expect(() => writeFileSync(link(file, join(SCRATCH, 'lock')), 'agent', { flag: 'wx' })).toThrow('EEXIST');
    expect(fs.existsSync(file)).toBe(false);
  });

  test('a folder the operator granted, but not a hidden one in it', () => {
    const work = dirname(outsideFile('work/plan.md'));
    const hook = outsideFile('work/.git/hooks/pre-commit');
    grant([work]);
    writeFileSync(link(join(work, 'plan.md'), join(SCRATCH, 'plan.md')), 'agent');
    expect(read(join(work, 'plan.md'))).toBe('agent');
    expect(() => appendFileSync(link(hook, join(SCRATCH, 'hook.md')), 'agent')).toThrow('leads to');
    expect(read(hook)).toBe(LEFT_ALONE);
  });

  test('settings kept in a dotfiles repo, and any path outside the home', () => {
    const dotfiles = outsideFile('dotfiles/settings.json');
    writeFileAtomic(link(dotfiles, SETTINGS), '{}');
    expect(read(dotfiles)).toBe('{}');
    expect(fs.lstatSync(SETTINGS).isSymbolicLink()).toBe(true);

    writeFileSync(link(outsideFile('config'), join(OUTSIDE, 'config-link')), 'plugin');
    expect(read(join(OUTSIDE, 'config'))).toBe('plugin');
  });
});

test('nothing that runs outside the sandbox takes a write or a delete from node:fs', () => {
  const WRITES =
    /^(?:(?:write|append|copy|truncate|link|symlink|rename|rm|rmdir|unlink|mkdir|mkdtemp|cp)(?:File)?(?:Sync)?|createWriteStream)$/;
  const FS_IMPORT = /^import (?!type)(\{[^}]*\}|[^{};]+) from '(?:node:)?fs(?:\/promises)?'/gm;
  const files = ['src', 'skills/init/scripts', 'skills/upgrade/scripts'].flatMap((folder) =>
    [...new Bun.Glob('**/*.ts').scanSync(join(PLUGIN_SOURCE_ROOT, folder))].map((file) => join(PLUGIN_SOURCE_ROOT, folder, file))
  );
  const exempt = ['src/test.ts', 'src/shared/home-files.ts'];
  const offenders = files
    .map((file) => relative(PLUGIN_SOURCE_ROOT, file).replaceAll('\\', '/'))
    .filter((file) => !file.endsWith('.test.ts') && !exempt.includes(file))
    .filter((file) =>
      [...read(join(PLUGIN_SOURCE_ROOT, file)).matchAll(FS_IMPORT)].some(
        ([, names = '']) => !names.startsWith('{') || names.split(/[{},\s]+/).some((name) => WRITES.test(name))
      )
    );
  expect(files.length).toBeGreaterThan(300);
  expect(offenders, `Take writes and deletes from @/shared/home-files in: ${offenders.join(', ')}`).toEqual([]);
});
