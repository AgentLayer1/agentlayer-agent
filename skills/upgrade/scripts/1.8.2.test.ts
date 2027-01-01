import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pluginName, RUNTIME_DIR } from '../../../src/shared/naming';

const SCRIPT = resolve(import.meta.dir, '1.8.2.ts');
const LOCAL = '.claude/settings.local.json';

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const folderWith = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'migrate-182-'));
  dirs.push(dir);
  Object.entries(files).forEach(([path, text]) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  });
  return dir;
};
const homeWith = (files: Record<string, string>): string =>
  folderWith({ [`${RUNTIME_DIR}/version.json`]: JSON.stringify({ plugin: pluginName() }), ...files });
const read = (dir: string, path: string): string => readFileSync(join(dir, path), 'utf-8');
const run = (home: string, extra: Record<string, string> = {}) => {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_')));
  const proc = spawnSync(process.execPath, [SCRIPT], { env: { ...inherited, ...extra, AGENT_HOME: home }, encoding: 'utf-8' });
  return { code: proc.status, report: JSON.parse(proc.stdout.trim().split('\n').at(-1) ?? '{}') };
};

test('a folder kept elsewhere is copied in, and nothing of the option is left', () => {
  const vault = folderWith({
    'index.md': '# Index\n',
    'user/profile.md': 'about Ada\n',
    'raw/sessions/2026-12-30.md': 'from the vault\n',
    '.git/HEAD': 'ref: refs/heads/main\n'
  });
  symlinkSync('index.md', join(vault, 'latest.md'));
  const written = new Date('2026-12-01T00:00:00Z');
  utimesSync(join(vault, 'index.md'), written, written);
  const home = homeWith({
    'AGENTS.md': `Facets are in \`${vault}/user/\`.\nTasks live at \`projects/<slug>/tasks/\`.\n`,
    '.claude/CLAUDE.md': `@../AGENTS.md\n@${vault}/index.md\n@../projects/TASKS.md\n`,
    'knowledge/raw/sessions/2026-12-30.md': 'written since the update\n',
    [LOCAL]: JSON.stringify({
      env: { AGENT_KNOWLEDGE: vault, AGENT_HOME_TIMEZONE: 'Asia/Kuala_Lumpur' },
      permissions: { allow: [`Read(/${vault}/**)`, `Edit(/${vault}/**)`, 'Bash(ls *)'], deny: [`Read(/${vault}/**)`] },
      sandbox: { filesystem: { allowWrite: [vault, '/code'] } }
    })
  });

  const { code, report } = run(home);

  expect(code).toBe(0);
  expect(report).toMatchObject({ ok: true, copied: { knowledge: 3 }, links: [join(vault, 'latest.md')], repositories: [vault], left: [vault], setElsewhere: [] });
  expect(read(home, 'knowledge/user/profile.md')).toBe('about Ada\n');
  expect(statSync(join(home, 'knowledge/index.md')).mtimeMs).toBe(written.getTime());
  expect(existsSync(join(home, 'knowledge/.git'))).toBe(false);
  expect(read(home, 'knowledge/raw/sessions/2026-12-30.md')).toBe('from the vault\n');
  expect(report.kept.map((path: string) => read(home, path))).toEqual(['written since the update\n']);
  expect(read(home, 'AGENTS.md')).toBe('Facets are in `knowledge/user/`.\nTasks live at `projects/<slug>/tasks/`.\n');
  expect(read(home, '.claude/CLAUDE.md')).toBe('@../AGENTS.md\n@../knowledge/index.md\n@../projects/TASKS.md\n');
  expect(JSON.parse(read(home, LOCAL))).toEqual({
    env: { AGENT_HOME_TIMEZONE: 'Asia/Kuala_Lumpur' },
    permissions: { allow: ['Bash(ls *)'], deny: [`Read(/${vault}/**)`] },
    sandbox: { filesystem: { allowWrite: ['/code'] } }
  });
  expect(read(vault, 'user/profile.md'), 'the folder is the operator’s to delete').toBe('about Ada\n');

  writeFileSync(join(home, 'knowledge/index.md'), 'written after the upgrade');
  // The server that runs this still holds the value it started with.
  expect(run(home, { AGENT_KNOWLEDGE: vault }).report).toMatchObject({ ok: true, copied: {}, left: [], setElsewhere: [] });
  expect(read(home, 'knowledge/index.md')).toBe('written after the upgrade');
});

test('a folder only the shell profile names is copied in once, and the line is left to the operator', () => {
  const vault = folderWith({ 'index.md': 'the vault\n' });
  const home = homeWith({ '.claude/CLAUDE.md': `@${vault}/memory/index.md\n`, 'knowledge/index.md': 'since the update\n' });
  const { report } = run(home, { AGENT_KNOWLEDGE: vault });
  expect(report).toMatchObject({ ok: true, copied: { knowledge: 1 }, setElsewhere: ['AGENT_KNOWLEDGE'] });
  expect(read(home, 'knowledge/index.md')).toBe('the vault\n');
  expect(read(home, '.claude/CLAUDE.md')).toBe('@../knowledge/memory/index.md\n');

  writeFileSync(join(home, 'knowledge/index.md'), 'written after the upgrade');
  expect(run(home, { AGENT_KNOWLEDGE: vault }).report).toMatchObject({ ok: true, copied: {}, left: [] });
  expect(read(home, 'knowledge/index.md')).toBe('written after the upgrade');
});

test('an import is never taken for a folder to copy, only pointed out', () => {
  const notes = folderWith({ 'TASKS.md': 'mine', 'private/diary.md': 'dear diary' });
  const bridge = `@${notes}/TASKS.md\n@../knowledge/index.md\n@../knowledge/memory/index.md\n`;
  const home = homeWith({ '.claude/CLAUDE.md': bridge });
  expect(run(home).report).toMatchObject({ ok: true, copied: {}, notImported: ['@../projects/TASKS.md'] });
  expect(existsSync(join(home, 'projects'))).toBe(false);
  expect(read(home, '.claude/CLAUDE.md')).toBe(bridge);
});

test('a path with a space is found however it is written, and a folder with nothing in it is kept', () => {
  const root = folderWith({ 'My Brain/acme/README.md': '# Acme\n' });
  const brain = join(root, 'My Brain');
  mkdirSync(join(brain, 'acme/tasks'));
  const escaped = brain.replaceAll(' ', '\\ ');
  const home = homeWith({ '.claude/CLAUDE.md': `@${escaped}/TASKS.md\r\n`, [LOCAL]: JSON.stringify({ env: { AGENT_PROJECTS: brain } }) });
  expect(run(home).report.ok).toBe(true);
  expect(read(home, '.claude/CLAUDE.md')).toBe('@../projects/TASKS.md\r\n');
  expect(statSync(join(home, 'projects/acme/tasks')).isDirectory()).toBe(true);
});

test('after the operator puts the old settings back, the next upgrade copies what is new', () => {
  const vault = folderWith({ 'index.md': 'one' });
  const settings = JSON.stringify({ env: { AGENT_KNOWLEDGE: vault } });
  const home = homeWith({ [LOCAL]: settings });
  run(home);
  writeFileSync(join(home, LOCAL), settings);
  writeFileSync(join(vault, 'index.md'), 'two');
  expect(run(home).report).toMatchObject({ ok: true, copied: { knowledge: 1 } });
  expect(read(home, 'knowledge/index.md')).toBe('two');
});

test('what a run that stopped had set aside is named by the one that finishes', () => {
  const [vault, work] = [folderWith({ 'index.md': 'old' }), folderWith({ 'acme/README.md': '# Acme\n' })];
  const home = homeWith({ [LOCAL]: JSON.stringify({ env: { AGENT_KNOWLEDGE: vault, AGENT_PROJECTS: work } }), 'projects/acme': 'a file' });
  expect(run(home).code).toBe(1);
  writeFileSync(join(home, 'knowledge/index.md'), 'written between the runs');
  const stopped = run(home);
  expect(stopped.code).toBe(1);
  expect(stopped.report.kept.map((path: string) => read(home, path))).toEqual(['written between the runs']);
  rmSync(join(home, 'projects/acme'));
  const { report } = run(home);
  expect(report).toMatchObject({ ok: true, kept: stopped.report.kept });
  expect(report.next[0]).toContain(report.kept[0]);
});

test('a folder that is also where the code is keeps its write grant', () => {
  const code = folderWith({ 'acme/README.md': '# Acme\n' });
  const grants = { permissions: { additionalDirectories: [code] }, sandbox: { filesystem: { allowWrite: [code] } } };
  const home = homeWith({ [LOCAL]: JSON.stringify({ env: { AGENT_PROJECTS: code }, ...grants }) });
  expect(run(home).report.ok).toBe(true);
  expect(JSON.parse(read(home, LOCAL))).toEqual({ env: {}, ...grants });
});

test('a blank value on this machine means the home’s own folder', () => {
  const shared = folderWith({ 'acme/README.md': 'theirs' });
  const home = homeWith({
    [LOCAL]: JSON.stringify({ env: { AGENT_PROJECTS: '' } }),
    '.claude/settings.json': JSON.stringify({ env: { AGENT_PROJECTS: shared } }),
    'projects/acme/README.md': 'live'
  });
  expect(run(home).report).toMatchObject({ ok: true, copied: {} });
  expect(read(home, 'projects/acme/README.md')).toBe('live');
  expect(read(home, '.claude/settings.json')).not.toContain('AGENT_PROJECTS');
});

test('one folder inside another goes to its own place, once', () => {
  const vault = folderWith({ 'index.md': 'i', 'projects/acme/README.md': '# Acme\n', 'projects/acme/app/.git/HEAD': 'ref' });
  const home = homeWith({
    '.claude/CLAUDE.md': `@${vault}/memory/index.md\n@${vault}/projects/TASKS.md\n`,
    [LOCAL]: JSON.stringify({ env: { AGENT_KNOWLEDGE: `${vault}/`, AGENT_PROJECTS: join(vault, 'projects') } })
  });
  const { report } = run(home);
  expect(report).toMatchObject({ ok: true, copied: { knowledge: 1, projects: 1 }, repositories: [join(vault, 'projects/acme/app')] });
  expect(read(home, 'projects/acme/README.md')).toBe('# Acme\n');
  expect(existsSync(join(home, 'knowledge/projects'))).toBe(false);
  expect(read(home, '.claude/CLAUDE.md')).toBe('@../knowledge/memory/index.md\n@../projects/TASKS.md\n');
});

test('one folder inside another is told apart when a link spells it', () => {
  const vault = folderWith({ 'index.md': 'i', 'projects/acme/README.md': '# Acme\n' });
  const link = join(folderWith({}), 'vault');
  symlinkSync(vault, link);
  const home = homeWith({ [LOCAL]: JSON.stringify({ env: { AGENT_KNOWLEDGE: vault, AGENT_PROJECTS: join(link, 'projects') } }) });
  expect(run(home).report).toMatchObject({ ok: true, copied: { knowledge: 1, projects: 1 } });
  expect(existsSync(join(home, 'knowledge/projects'))).toBe(false);
});

test('a folder under another name in the home moves to its own', () => {
  const home = homeWith({
    'work/acme/README.md': '# Acme\n',
    'AGENTS.md': 'Tasks live at `work/<slug>/tasks/`, never in `homework/`.\n',
    '.claude/CLAUDE.md': '@../work/TASKS.md\n',
    'docs/plans/a.md': 'a plan',
    '.claude/settings.json': JSON.stringify({ env: { AGENT_PROJECTS: './work', AGENT_REPORTS: './docs' }, plansDirectory: './docs/plans' })
  });
  expect(run(home).report).toMatchObject({ ok: true, copied: { projects: 1, reports: 1 } });
  expect(JSON.parse(read(home, '.claude/settings.json'))).toEqual({ env: {}, plansDirectory: './reports/plans' });
  expect(read(home, 'projects/acme/README.md')).toBe('# Acme\n');
  expect(read(home, 'AGENTS.md')).toBe('Tasks live at `projects/<slug>/tasks/`, never in `homework/`.\n');
  expect(read(home, '.claude/CLAUDE.md')).toBe('@../projects/TASKS.md\n');
});

test('a folder that is missing, or that holds the home, stops the run with nothing changed', () => {
  const reports = folderWith({ 'plans/a.md': 'a' });
  const broken = (key: string, value: string): string => homeWith({ [LOCAL]: JSON.stringify({ env: { AGENT_REPORTS: reports, [key]: value } }) });
  const gone = broken('AGENT_KNOWLEDGE', join(reports, 'not-mounted'));
  const around = broken('AGENT_PROJECTS', '..');
  for (const [home, reason] of [[gone, "isn't there"], [around, 'holds the home itself']] as const) {
    const before = read(home, LOCAL);
    const { code, report } = run(home);
    expect(code).toBe(1);
    expect(report.error).toContain(reason);
    expect(read(home, LOCAL)).toBe(before);
    expect(existsSync(join(home, 'reports'))).toBe(false);
  }
});

test('a home that never used it is left alone', () => {
  const home = homeWith({ [LOCAL]: '{"env":{}}', '.claude/CLAUDE.md': '@../knowledge/index.md\n@../knowledge/memory/index.md\n@../projects/TASKS.md\n' });
  expect(run(home).report).toEqual({
    ok: true,
    version: '1.8.2',
    copied: {},
    kept: [],
    links: [],
    repositories: [],
    left: [],
    setElsewhere: [],
    notImported: [],
    next: []
  });
  expect(read(home, LOCAL)).toBe('{"env":{}}');
  expect(existsSync(join(home, RUNTIME_DIR, 'updates'))).toBe(false);
});
