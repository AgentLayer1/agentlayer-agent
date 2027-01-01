import { FILES, FOLDERS } from '@/config';
import { capture } from '@/knowledge/capture';
import { startPrompt } from '@/sessions/launch';
import * as homeFiles from '@/shared/home-files';
import { appendFileSync, renameSync, rmSync, writeFileSync } from '@/shared/home-files';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { writeFileAtomic } from '@/shared/utils';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';

const HOME = FOLDERS.HOME;
const OUTSIDE = fs.mkdtempSync(join(tmpdir(), 'home-files-'));
const SETTINGS = join(HOME, '.claude', 'settings.json');
const SCRATCH = join(HOME, 'link-tests');
const LEFT_ALONE = 'the operator’s own';
// The operator's own settings, pinned to a folder of the test's.
const USER_SETTINGS = fs.mkdtempSync(join(tmpdir(), 'home-files-user-'));
const configDir = process.env.CLAUDE_CONFIG_DIR;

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

beforeAll(() => {
  process.env.CLAUDE_CONFIG_DIR = USER_SETTINGS;
});
beforeEach(() => {
  fs.rmSync(SETTINGS, { force: true });
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(SCRATCH, { recursive: true });
});
afterAll(() => {
  if (configDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR;
  } else {
    process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  [OUTSIDE, USER_SETTINGS, SCRATCH, FILES.FEEDBACK, FOLDERS.PROMPTS].forEach((path) => fs.rmSync(path, { recursive: true, force: true }));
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

  test('every write and delete the module offers is refused through a linked folder', async () => {
    const own = join(SCRATCH, 'own');
    // Each as `node:fs` is called, with `at` inside the linked folder.
    const calls: Record<string, readonly ((at: string) => unknown)[]> = {
      writable: [(at) => homeFiles.writable(at)],
      writeFileSync: [(at) => homeFiles.writeFileSync(at, 'agent')],
      appendFileSync: [(at) => homeFiles.appendFileSync(at, 'agent')],
      copyFileSync: [(at) => homeFiles.copyFileSync(own, at)],
      cpSync: [(at) => homeFiles.cpSync(own, at)],
      mkdirSync: [(at) => homeFiles.mkdirSync(`${at}-new`)],
      mkdtempSync: [(at) => homeFiles.mkdtempSync(at)],
      linkSync: [(at) => homeFiles.linkSync(own, `${at}-new`)],
      symlinkSync: [(at) => homeFiles.symlinkSync(own, `${at}-new`)],
      renameSync: [(at) => homeFiles.renameSync(own, at), (at) => homeFiles.renameSync(at, own)],
      rmSync: [(at) => homeFiles.rmSync(at, { recursive: true, force: true })],
      rmdirSync: [(at) => homeFiles.rmdirSync(dirname(at))],
      writeFile: [(at) => homeFiles.writeFile(at, 'agent')],
      appendFile: [(at) => homeFiles.appendFile(at, 'agent')],
      copyFile: [(at) => homeFiles.copyFile(own, at)],
      truncate: [(at) => homeFiles.truncate(at)],
      link: [(at) => homeFiles.link(own, `${at}-new`)],
      mkdir: [(at) => homeFiles.mkdir(`${at}-new`)],
      rename: [(at) => homeFiles.rename(own, at), (at) => homeFiles.rename(at, own)],
      rm: [(at) => homeFiles.rm(at, { recursive: true, force: true })]
    };
    expect(Object.keys(calls).toSorted()).toEqual(Object.keys(homeFiles).filter((name) => name !== 'LinkRefused').toSorted());

    const file = outsideFile('table/inner/one');
    const folder = link(join(OUTSIDE, 'table'), join(SCRATCH, 'table'));
    fs.writeFileSync(own, 'agent');
    for (const [name, attempts] of Object.entries(calls)) {
      for (const attempt of attempts) {
        const outcome = await Promise.try(() => attempt(join(folder, 'inner', 'one'))).then(() => 'went through', (error: unknown) => error);
        expect(outcome, name).toBeInstanceOf(homeFiles.LinkRefused);
      }
    }
    expect(fs.readdirSync(dirname(file))).toEqual(['one']);
    expect(read(file)).toBe(LEFT_ALONE);
    expect(read(own)).toBe('agent');
  });

  test('a slash after a link still means the link, never the folder it leads to', () => {
    const file = outsideFile('album/one.jpg');
    const at = link(dirname(file), join(SCRATCH, 'album'));
    renameSync(`${at}/`, join(SCRATCH, 'moved'));
    expect(fs.lstatSync(join(SCRATCH, 'moved')).isSymbolicLink()).toBe(true);
    rmSync(`${join(SCRATCH, 'moved')}/`, { recursive: true, force: true });
    expect(fs.existsSync(join(SCRATCH, 'moved'))).toBe(false);
    expect(read(file)).toBe(LEFT_ALONE);
  });

  test('a folder the operator granted is held to it too, and one granted by name may be hidden', () => {
    const granted = join(OUTSIDE, 'granted');
    const file = outsideFile('beside');
    const hidden = outsideFile('granted/.hidden/one');
    const repo = join(granted, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    grant([granted]);
    writeFileSync(join(repo, 'own'), 'agent');
    expect(() => writeFileSync(link(file, join(repo, '.env.local')), 'agent')).toThrow('leads to');
    expect(() => writeFileSync(link(join(OUTSIDE, 'none'), join(repo, 'new')), 'agent')).toThrow('leads to');
    expect(() => writeFileSync(link(hidden, join(repo, 'one')), 'agent')).toThrow('hidden folder');
    expect([file, hidden].map(read)).toEqual([LEFT_ALONE, LEFT_ALONE]);
    [[granted, dirname(hidden)], [dirname(hidden), granted]].forEach((folders) => {
      grant(folders);
      writeFileSync(join(repo, 'one'), LEFT_ALONE);
    });
  });

  test('a folder named inside another one counts only while it is still in it', () => {
    const outer = join(OUTSIDE, 'outer');
    const inner = join(outer, 'inner');
    const file = outsideFile('elsewhere/kept');
    fs.mkdirSync(inner, { recursive: true });
    grant([outer, inner]);
    writeFileSync(join(inner, 'own'), 'agent');
    link(dirname(file), inner);
    expect(() => writeFileSync(join(inner, 'kept'), 'agent')).toThrow('leads to');

    // The same for one named by a variable, inside the home or inside a granted folder.
    for (const named of [join(SCRATCH, 'knowledge'), join(outer, 'reports')]) {
      process.env.AGENT_REPORTS = named;
      try {
        link(dirname(file), named);
        expect(() => writeFileSync(join(named, 'kept'), 'agent')).toThrow('leads to');
      } finally {
        delete process.env.AGENT_REPORTS;
      }
    }
    expect(read(file)).toBe(LEFT_ALONE);
  });

  test('a folder granted in the operator’s own settings counts as granted', () => {
    const shared = join(OUTSIDE, 'shared');
    fs.mkdirSync(shared, { recursive: true });
    const at = link(shared, join(SCRATCH, 'shared'));
    expect(() => writeFileSync(join(at, 'one'), 'agent')).toThrow('leads to');
    fs.writeFileSync(join(USER_SETTINGS, 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [shared] } }));
    try {
      writeFileSync(join(at, 'one'), 'agent');
      expect(read(join(shared, 'one'))).toBe('agent');
    } finally {
      fs.rmSync(join(USER_SETTINGS, 'settings.json'));
    }
  });

  test('secrets the operator keeps elsewhere still save, but never through a `.state` made a link', () => {
    const vault = join(OUTSIDE, 'vault');
    fs.mkdirSync(join(vault, 'secrets'), { recursive: true });
    const home = join(OUTSIDE, 'home');
    link(join(vault, 'secrets'), join(home, '.state', 'secrets'));
    process.env.AGENT_HOME = home;
    try {
      writeFileSync(join(home, '.state', 'secrets', 'one'), 'token');
      expect(read(join(vault, 'secrets', 'one'))).toBe('token');
      link(vault, join(home, '.state'));
      expect(() => writeFileSync(join(home, '.state', 'secrets', 'two'), 'token')).toThrow('leads to');
    } finally {
      process.env.AGENT_HOME = HOME;
    }
  });

  test('settings can be made in a folder linked from a dotfiles repo', () => {
    const dotfiles = join(OUTSIDE, 'dotfiles');
    fs.mkdirSync(dotfiles, { recursive: true });
    const folder = dirname(SETTINGS);
    fs.rmSync(folder, { recursive: true, force: true });
    link(dotfiles, folder);
    try {
      writeFileAtomic(join(folder, 'settings.local.json'), '{}');
      expect(read(join(dotfiles, 'settings.local.json'))).toBe('{}');
    } finally {
      fs.rmSync(folder);
    }
  });

  test('saving a rule and starting a session leave what their linked paths lead to', async () => {
    const profile = outsideFile('profile');
    link(profile, FILES.FEEDBACK);
    await expect(capture({ kind: 'feedback', text: 'echo agent' })).rejects.toThrow('leads to');
    expect(read(profile)).toBe(LEFT_ALONE);

    const old = outsideFile('old/letter.txt');
    fs.utimesSync(old, 1, 1);
    link(dirname(old), FOLDERS.PROMPTS);
    const started = startPrompt({ id: 'p-1', prompt: 'hello', title: 'Hello' }, { home: HOME, adapters: [], env: {}, now: new Date() }, undefined);
    expect(started).toHaveProperty('error');
    expect(fs.readdirSync(dirname(old))).toEqual(['letter.txt']);
  });

  test.each([
    ['a link’s target', (inner: string, name: string) => link(`${inner}/../${name}`, join(SCRATCH, 'note.md'))],
    ['the path itself', (inner: string, name: string) => `${join(SCRATCH, inner)}/../${name}`]
  ])('a “..” in %s leaves the folder a link led to, as the system reads it', (_where, pathTo) => {
    const file = outsideFile('deep/mine');
    fs.mkdirSync(join(dirname(file), 'inner'), { recursive: true });
    link(join(dirname(file), 'inner'), join(SCRATCH, 'inner'));
    expect(() => writeFileSync(pathTo('inner', 'mine'), 'agent')).toThrow('leads to');
    expect(read(file)).toBe(LEFT_ALONE);
  });

  test('where a path leads is where the system says it does', () => {
    const real = join(SCRATCH, 'real');
    fs.mkdirSync(join(real, 'a', 'b'), { recursive: true });
    fs.writeFileSync(join(real, 'file'), 'before');
    link('real/a/b', join(SCRATCH, 'short'));
    link('../../file', join(real, 'a', 'b', 'up'));
    ['short/up', 'short/../../file', './short/./up'].forEach((path) => {
      writeFileSync(`${SCRATCH}/${path}`, path);
      expect(read(join(real, 'file'))).toBe(path);
    });
    expect(() => writeFileSync(link('loop', join(SCRATCH, 'loop')), 'agent')).toThrow('too many links');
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

  test('a folder granted by its place beside the home', () => {
    const notes = dirname(outsideFile('notes/plan.md'));
    fs.mkdirSync(dirname(SETTINGS), { recursive: true });
    fs.writeFileSync(SETTINGS, JSON.stringify({ permissions: { additionalDirectories: [relative(HOME, fs.realpathSync(notes))] } }));
    writeFileSync(link(join(notes, 'plan.md'), join(SCRATCH, 'plan.md')), 'agent');
    expect(read(join(notes, 'plan.md'))).toBe('agent');
  });

  test('links between the home and a brain folder kept elsewhere, and no further', () => {
    const vault = join(OUTSIDE, 'vault');
    fs.mkdirSync(join(vault, 'notes'), { recursive: true });
    process.env.AGENT_KNOWLEDGE = vault;
    try {
      writeFileSync(join(link(vault, join(SCRATCH, 'brain')), 'notes', 'a.md'), 'to the vault');
      expect(read(join(vault, 'notes', 'a.md'))).toBe('to the vault');
      writeFileSync(join(link(SCRATCH, join(vault, 'home')), 'b.md'), 'back home');
      expect(read(join(SCRATCH, 'b.md'))).toBe('back home');
      const file = outsideFile('profile');
      expect(() => writeFileSync(link(file, join(vault, 'c.md')), 'agent')).toThrow('leads to');
      expect(read(file)).toBe(LEFT_ALONE);
    } finally {
      delete process.env.AGENT_KNOWLEDGE;
    }
  });

  test('a grant in the machine’s own settings', () => {
    const local = join(HOME, '.claude', 'settings.local.json');
    const notes = dirname(outsideFile('local/plan.md'));
    grant([]);
    fs.writeFileSync(local, JSON.stringify({ sandbox: { filesystem: { allowWrite: [notes] } } }));
    try {
      writeFileSync(link(join(notes, 'plan.md'), join(SCRATCH, 'plan.md')), 'agent');
      expect(read(join(notes, 'plan.md'))).toBe('agent');
    } finally {
      fs.rmSync(local);
    }
  });

  test.each(['.claude-plugin', '.codex-plugin', '.antigravity-plugin'])('a plugin’s folder (%s) is never reached, even inside a granted one', (manifest) => {
    const source = outsideFile(`work/${manifest.slice(1)}/src/tool.ts`);
    fs.mkdirSync(join(OUTSIDE, 'work', manifest.slice(1), manifest), { recursive: true });
    grant([join(OUTSIDE, 'work')]);
    expect(() => appendFileSync(link(source, join(SCRATCH, 'tool.md')), 'agent')).toThrow("a plugin's");
    expect(read(source)).toBe(LEFT_ALONE);
  });

  test('settings that don’t parse are named, not mistaken for a missing grant', () => {
    fs.mkdirSync(dirname(SETTINGS), { recursive: true });
    fs.writeFileSync(SETTINGS, '{');
    expect(() => writeFileSync(link(outsideFile('any'), join(SCRATCH, 'any.md')), 'agent')).toThrow('not valid JSON');
  });

  test('settings kept in a dotfiles repo, and any path outside the home', () => {
    const dotfiles = outsideFile('dotfiles/settings.json');
    writeFileAtomic(link(dotfiles, SETTINGS), '{}');
    expect(read(dotfiles)).toBe('{}');
    expect(fs.lstatSync(SETTINGS).isSymbolicLink()).toBe(true);

    const skill = outsideFile('dotfiles/SKILL.md');
    expect(() => writeFileAtomic(link(skill, join(HOME, '.claude', 'rules', 'linked.md')), 'agent')).toThrow('leads to');
    fs.rmSync(join(HOME, '.claude', 'rules'), { recursive: true });

    writeFileSync(link(outsideFile('config'), join(OUTSIDE, 'config-link')), 'plugin');
    expect(read(join(OUTSIDE, 'config'))).toBe('plugin');
  });
});

test('nothing that runs outside the sandbox takes a write or a delete from node:fs', () => {
  const WRITES =
    /^(?:(?:write|append|copy|truncate|link|symlink|rename|rm|rmdir|unlink|mkdir|mkdtemp|cp)(?:File)?(?:Sync)?|createWriteStream|promises)$/;
  // The names a source takes from node:fs that write or delete; the whole module, or a load at run time, counts as both.
  const taken = (source: string): string[] =>
    ts.createSourceFile('a.ts', source, ts.ScriptTarget.Latest).statements.flatMap((statement) => {
      const isTaken = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement);
      if (!isTaken || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) {
        const text = source.slice(statement.pos, statement.end);
        return /(?:require|import)\(\s*['"`](?:node:)?fs(?:\/promises)?['"`]|\bBun\.write\((?!Bun\.stdout\b)/.test(text) ? ['*'] : [];
      }
      if (!/^(?:node:)?fs(?:\/promises)?$/.test(statement.moduleSpecifier.text)) {
        return [];
      }
      if (ts.isExportDeclaration(statement)) {
        return ['*'];
      }
      const clause = statement.importClause;
      if (clause === undefined || clause.isTypeOnly) {
        return [];
      }
      const bindings = clause.namedBindings;
      return clause.name || bindings === undefined || ts.isNamespaceImport(bindings)
        ? ['*']
        : bindings.elements
            .filter((element) => !element.isTypeOnly)
            .map((element) => (element.propertyName ?? element.name).text)
            .filter((name) => WRITES.test(name));
    });
  expect(taken('import {\n  readFileSync,\n  rmSync as remove\n} from "fs"')).toEqual(['rmSync']);
  expect(taken("import { promises } from 'node:fs';")).toEqual(['promises']);
  [
    "import * as fs from 'node:fs';",
    "const fs = await import('node:fs/promises');",
    "export { writeFileSync } from 'node:fs';",
    "await Bun.write(path, 'text');"
  ].forEach((source) => expect(taken(source), source).toEqual(['*']));
  expect(taken("import { existsSync, type Stats } from 'node:fs';\nimport type { RmOptions } from 'node:fs';\nBun.write(Bun.stdout, 'text');")).toEqual([]);

  const files = ['src', 'skills/init/scripts', 'skills/upgrade/scripts', 'skills/browser-flows'].flatMap((folder) =>
    [...new Bun.Glob('**/*.ts').scanSync(join(PLUGIN_SOURCE_ROOT, folder))].map((file) => join(PLUGIN_SOURCE_ROOT, folder, file))
  );
  const exempt = ['src/test.ts', 'src/shared/home-files.ts'];
  const offenders = files
    .map((file) => relative(PLUGIN_SOURCE_ROOT, file).replaceAll('\\', '/'))
    .filter((file) => !file.endsWith('.test.ts') && !exempt.includes(file) && taken(read(join(PLUGIN_SOURCE_ROOT, file))).length > 0);
  expect(files.length).toBeGreaterThan(300);
  expect(offenders, `Take writes and deletes from @/shared/home-files in: ${offenders.join(', ')}`).toEqual([]);
});
