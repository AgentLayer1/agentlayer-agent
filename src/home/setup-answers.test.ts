import { saveSetupAnswers } from '@/home/setup-answers';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

let user = '';
let home = '';
beforeEach(() => {
  user = realpathSync(mkdtempSync(join(tmpdir(), 'setup-answers-')));
  home = join(user, 'Documents', 'Agents', 'Nova');
  mkdirSync(home, { recursive: true });
});
afterEach(() => rmSync(user, { recursive: true, force: true }));

const folder = (...parts: string[]): string => {
  const path = join(user, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};
const linked = (to: string, path: string): string => {
  symlinkSync(to, path);
  return path;
};
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const read = (name: string): string => readFileSync(join(home, '.claude', name), 'utf-8');
const json = (name: string): Record<string, unknown> => JSON.parse(read(name));
const save = (more: object = {}) =>
  saveSetupAnswers({ agentName: 'Nova', homeTimezone: 'Asia/Kuala_Lumpur', ...more }, home, user);

test('a new home gets its settings, the bridge with every placeholder filled, and the language rules', () => {
  const { written, grants } = save();
  expect(written).toEqual([
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/CLAUDE.md',
    '.claude/rules/typescript.md',
    '.claude/rules/swift.md'
  ]);
  expect(grants).toBeUndefined();
  expect(json('settings.json')).toEqual({ $schema: expect.any(String) });
  expect(json('settings.local.json')).toEqual({ env: { AGENT_HOME_TIMEZONE: 'Asia/Kuala_Lumpur' } });
  expect(read('CLAUDE.md')).toContain('@../knowledge/memory/index.md');
  expect(read('CLAUDE.md')).toContain('bridge for Nova');
  expect(read('CLAUDE.md')).not.toContain('{{');
});

test('what the files already hold stays, and an edited bridge or rule is never replaced', () => {
  put(join(home, '.claude', 'settings.json'), '{"model":"fable","permissions":{"deny":["Read(./x)"]}}');
  put(
    join(home, '.claude', 'settings.local.json'),
    '{"env":{"MINE":"1"},"permissions":{"additionalDirectories":["/kept"]},"sandbox":{"enabled":true}}'
  );
  put(join(home, '.claude', 'CLAUDE.md'), '@../AGENTS.md\nmine');
  const repo = folder('code', 'acme', 'app');
  const root = join(user, 'code', 'acme');
  expect(save({ codePath: repo, writableFolder: root }).written).not.toContain('.claude/CLAUDE.md');
  expect(read('CLAUDE.md')).toBe('@../AGENTS.md\nmine');
  expect(json('settings.json')).toMatchObject({ model: 'fable', permissions: { deny: ['Read(./x)'] } });
  expect(json('settings.local.json')).toMatchObject({
    env: { MINE: '1', AGENT_CODE_PATH: repo },
    permissions: { additionalDirectories: ['/kept', root] },
    sandbox: { enabled: true, filesystem: { allowWrite: [root] } }
  });
  save({ codePath: repo, writableFolder: root });
  expect(json('settings.local.json')).toMatchObject({ permissions: { additionalDirectories: ['/kept', root] } });
});

test('another answer takes back what the one before it granted', () => {
  const [first, second] = [folder('code', 'acme', 'app'), folder('work', 'site')];
  const granted = () => {
    const { permissions, sandbox } = json('settings.local.json') as {
      permissions: { additionalDirectories: string[] };
      sandbox: { filesystem: { allowWrite: string[] } };
    };
    expect(sandbox.filesystem.allowWrite).toEqual(permissions.additionalDirectories);
    return permissions.additionalDirectories;
  };
  save({ codePath: first, writableFolder: dirname(first) });
  expect(granted()).toEqual([dirname(first)]);
  save({ codePath: first });
  expect(granted(), 'the same repository, and no more').toEqual([first]);
  expect(save({ codePath: second }).removed, 'said, since it may have been their own').toEqual([first]);
  expect(granted(), 'another repository').toEqual([second]);
  save();
  expect(granted(), 'no answer about code').toEqual([second]);
  save({ codePath: folder('Documents', 'Agents', 'Nova', 'code') });
  expect(granted(), 'code inside the home').toEqual([]);
});

test('the repositories beside the one named are listed, never their worktrees', () => {
  const repo = folder('code', 'acme', 'app');
  folder('code', 'acme', 'app', '.git');
  folder('code', 'acme', 'site', '.git');
  put(join(user, 'code', 'acme', 'app-fix', '.git'), 'gitdir: elsewhere');
  save({ codePath: repo, writableFolder: dirname(repo) });
  const names = (json('settings.local.json').env as Record<string, string>).AGENT_GIT_REPOS;
  expect(names).toBe([repo, join(user, 'code', 'acme', 'site')].join(','));
});

test('a repository the operator listed from elsewhere stays listed', () => {
  const app = folder('dev', 'app');
  const other = folder('client', 'site');
  [app, other].forEach((path) => mkdirSync(join(path, '.git')));
  put(join(home, '.claude', 'settings.local.json'), JSON.stringify({ env: { AGENT_CODE_PATH: app, AGENT_GIT_REPOS: `${app},${other}` } }));
  const lib = folder('dev', 'lib');
  mkdirSync(join(lib, '.git'));
  save({ codePath: app, writableFolder: dirname(app) });
  expect(json('settings.local.json')).toMatchObject({ env: { AGENT_GIT_REPOS: [app, lib, other].join(',') } });
});

test('a repository the operator listed beside the one named stays, unless the answer before brought it in', () => {
  const [app, lib] = [folder('dev', 'app'), folder('dev', 'lib')];
  [app, lib].forEach((path) => mkdirSync(join(path, '.git')));
  const repos = () => (json('settings.local.json').env as Record<string, string>).AGENT_GIT_REPOS;
  put(join(home, '.claude', 'settings.local.json'), JSON.stringify({ env: { AGENT_CODE_PATH: app, AGENT_GIT_REPOS: `${app},${lib}` } }));
  save({ codePath: app });
  expect(repos()).toBe(`${app},${lib}`);
  save({ codePath: app, writableFolder: dirname(app) });
  save({ codePath: app });
  expect(repos(), 'the folder they sit in was the answer before').toBe(app);
});

test('a project’s own CLAUDE.md gets the bridge below its text, once', () => {
  put(join(home, '.claude', 'CLAUDE.md'), 'Use tabs.\n');
  save();
  const joined = read('CLAUDE.md');
  expect(joined).toStartWith('Use tabs.\n\n@../AGENTS.md\n');
  expect(save().written).not.toContain('.claude/CLAUDE.md');
  expect(read('CLAUDE.md')).toBe(joined);
});

test('the repository alone unless they said more', () => {
  const repo = folder('code', 'app');
  folder('code', 'other', '.git');
  expect(save({ codePath: repo }).grants).toBe(repo);
  expect(json('settings.local.json')).toMatchObject({
    env: { AGENT_GIT_REPOS: repo },
    sandbox: { filesystem: { allowWrite: [repo] } }
  });
  expect(save({ codePath: folder('Documents', 'Agents', 'Nova', 'code') }).grants, 'inside the home').toBeUndefined();
});

test('refuses what it can’t use before writing anything', () => {
  const refused: [object, string][] = [
    [{ homeTimezone: 'Kuala Lumpur' }, "isn't a timezone"],
    [{ agentName: '{{AGENT_NAME}}' }, "won't work"],
    [{ codePath: join(user, 'missing') }, "isn't a folder"],
    [{ codePath: 'relative' }, "isn't a folder"],
    [{ codePath: user }, 'holds more than code'],
    [{ codePath: dirname(user) }, 'holds more than code'],
    [{ codePath: dirname(home) }, 'holds more than code'],
    [{ codePath: folder('app'), writableFolder: user }, 'give the repository alone'],
    [{ codePath: folder('Documents', 'app'), writableFolder: join(user, 'Documents') }, 'give the repository alone'],
    [{ codePath: folder('code', 'acme', 'app'), writableFolder: join(user, 'code') }, 'nor the folder it sits in'],
    [{ writableFolder: folder('code') }, 'needs the repository'],
    [{ codePath: linked(folder('keys'), join(home, 'code')) }, 'leads to'],
    [{ codePath: folder('.ssh') }, 'not code'],
    [{ codePath: folder('Library', 'LaunchAgents') }, 'not code'],
    [{ codePath: folder('First, Inc') }, 'has a comma'],
    [{ codePath: folder('code', 'app ') }, 'a space at one end']
  ];
  refused.forEach(([answers, why]) => expect(() => save(answers), why).toThrow(why));
  expect(existsSync(join(home, '.claude'))).toBe(false);
  put(join(home, '.claude', 'settings.local.json'), '{broken');
  expect(() => save()).toThrow();
  expect(existsSync(join(home, '.claude', 'settings.json')), 'neither file, when one doesn’t parse').toBe(false);
});
