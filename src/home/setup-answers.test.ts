import { codeRootOf, saveSetupAnswers } from '@/home/setup-answers';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const read = (name: string): string => readFileSync(join(home, '.claude', name), 'utf-8');
const json = (name: string): Record<string, unknown> => JSON.parse(read(name));
const save = (more: object = {}) =>
  saveSetupAnswers({ agentName: 'Nova', homeTimezone: 'Asia/Kuala_Lumpur', ...more }, home, user);

test('a new home gets its settings, the bridge with every placeholder filled, and the language rules', () => {
  const { written, grants } = save({ model: 'opus' });
  expect(written).toEqual([
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/CLAUDE.md',
    '.claude/rules/typescript.md',
    '.claude/rules/swift.md'
  ]);
  expect(grants).toBeUndefined();
  expect(json('settings.json')).toMatchObject({ model: 'opus' });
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
  put(join(home, '.claude', 'CLAUDE.md'), 'mine');
  const repo = folder('code', 'acme', 'app');
  expect(save({ codePath: repo }).written).not.toContain('.claude/CLAUDE.md');
  expect(read('CLAUDE.md')).toBe('mine');
  expect(json('settings.json')).toMatchObject({ model: 'fable', permissions: { deny: ['Read(./x)'] } });
  const root = join(user, 'code', 'acme');
  expect(json('settings.local.json')).toMatchObject({
    env: { MINE: '1', AGENT_CODE_PATH: repo },
    permissions: { additionalDirectories: ['/kept', root] },
    sandbox: { enabled: true, filesystem: { allowWrite: [root] } }
  });
  save({ codePath: repo });
  expect(json('settings.local.json')).toMatchObject({ permissions: { additionalDirectories: ['/kept', root] } });
});

test('the repositories beside the one named are listed, never their worktrees', () => {
  const repo = folder('code', 'acme', 'app');
  folder('code', 'acme', 'app', '.git');
  folder('code', 'acme', 'site', '.git');
  put(join(user, 'code', 'acme', 'app-fix', '.git'), 'gitdir: elsewhere');
  save({ codePath: repo });
  const names = (json('settings.local.json').env as Record<string, string>).AGENT_GIT_REPOS;
  expect(names).toBe([repo, join(user, 'code', 'acme', 'site')].join(','));
});

test('a repository straight in the user’s folder never hands over the whole of it', () => {
  const repo = folder('app');
  folder('other', '.git');
  expect(save({ codePath: repo }).grants).toBe(repo);
  expect(json('settings.local.json')).toMatchObject({
    env: { AGENT_GIT_REPOS: repo },
    sandbox: { filesystem: { allowWrite: [repo] } }
  });
  expect(codeRootOf(folder('Documents', 'app'), home, user), 'nor a folder that holds the agent').toBe(
    join(user, 'Documents', 'app')
  );
  expect(codeRootOf(folder('Documents', 'Agents', 'Nova', 'code'), home, user), 'inside the home').toBeUndefined();
});

test('refuses what it can’t use before writing anything', () => {
  const refused: [object, string][] = [
    [{ homeTimezone: 'Kuala Lumpur' }, "isn't a timezone"],
    [{ agentName: '{{AGENT_NAME}}' }, "won't work"],
    [{ model: 'opus; rm' }, "isn't a model's name"],
    [{ codePath: join(user, 'missing') }, "isn't a folder"],
    [{ codePath: 'relative' }, "isn't a folder"],
    [{ codePath: user }, 'holds more than code'],
    [{ codePath: dirname(user) }, 'holds more than code'],
    [{ codePath: dirname(home) }, 'holds more than code']
  ];
  refused.forEach(([answers, why]) => expect(() => save(answers), why).toThrow(why));
  expect(existsSync(join(home, '.claude'))).toBe(false);
  put(join(home, '.claude', 'settings.local.json'), '{broken');
  expect(() => save()).toThrow();
  expect(existsSync(join(home, '.claude', 'settings.json')), 'neither file, when one doesn’t parse').toBe(false);
});
