import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileIn, folderIn, parseLine, placed } from './clicks';
import { startTalk } from './talk';

describe("the grammar of the sidebar's clicks", () => {
  test("runs the sidebar's actions", () => {
    expect(parseLine('messages decide start p-a1')).toEqual({ kind: 'messages', choice: 'start', ids: ['p-a1'] });
    expect(parseLine('messages decide start p-a1 n-3'), 'an item that holds several').toEqual({ kind: 'messages', choice: 'start', ids: ['p-a1', 'n-3'] });
    expect(parseLine('messages decide later n-3')).toEqual({ kind: 'messages', choice: 'later', ids: ['n-3'] });
    expect(parseLine('messages decide dismiss p-a1')).toEqual({ kind: 'messages', choice: 'dismiss', ids: ['p-a1'] });
    expect(parseLine('responsibility run ai-news --exact')).toEqual({
      kind: 'responsibility',
      verb: 'run',
      name: 'ai-news'
    });
    expect(parseLine('responsibility pause sync-due')).toEqual({
      kind: 'responsibility',
      verb: 'pause',
      name: 'sync-due'
    });
    expect(parseLine('responsibility clear ai-news --exact')).toEqual({
      kind: 'responsibility',
      verb: 'clear',
      name: 'ai-news'
    });
    expect(parseLine('  responsibility resume weekly-goals  ')).toEqual({
      kind: 'responsibility',
      verb: 'resume',
      name: 'weekly-goals'
    });
    expect(parseLine('session look ai-news')).toEqual({ kind: 'session', topic: 'look', ref: 'ai-news' });
    expect(parseLine('session turn-on weekly-goals')).toEqual({ kind: 'session', topic: 'turn-on', ref: 'weekly-goals' });
    expect(parseLine('session discuss task:lo-096')).toEqual({ kind: 'session', topic: 'discuss', ref: 'task:lo-096' });
    expect(parseLine('session discuss goal:week:2')).toEqual({ kind: 'session', topic: 'discuss', ref: 'goal:week:2' });
    expect(parseLine('open file:///Users/ada/Agents/Ada/projects/x')).toEqual({ kind: 'open', href: 'file:///Users/ada/Agents/Ada/projects/x' });
  });

  test('refuses everything else, so no line reaches a shell or another verb', () => {
    [
      'rm -rf ~',
      'messages decide start p-a1; rm -rf ~',
      'messages decide start p-a1 --workspace=W-9',
      'messages decide start p-a1 ../etc',
      `messages decide start ${Array.from({ length: 21 }, (_, index) => `p-${index}`).join(' ')}`,
      'session discuss task:aa-001 --workspace=W-9',
      'messages decide maybe p-a1',
      'messages decide start',
      'responsibility retire ai-news',
      'responsibility run ../etc',
      'responsibility run AI-News',
      'responsibility run ai-news --exact --exact',
      'heartbeat tick',
      'session look ../etc',
      'session discuss ai-news',
      'session discuss task:x; rm -rf ~',
      'session discuss goal:week:2 now',
      'session chat ai-news',
      'open https://example.com',
      'open file:///Users/ada x',
      'open /Users/ada',
      'open',
      'session look ai-news --workspace=$(whoami)',
      ''
    ].forEach((line) => expect(parseLine(line), line).toEqual({ kind: 'refused' }));
  });
});

test('a click that opens a session or a file opens in the operator’s workspace, asked only then; other clicks pass as they came', () => {
  const asked: string[] = [];
  const here = () => {
    asked.push('asked');
    return 'ws-1';
  };
  const place = (line: string, workspace: () => string | null = here) => placed(parseLine(line), workspace);
  expect(place('messages decide start p-1')).toMatchObject({ workspace: 'ws-1' });
  expect(place('session discuss task:lo-1')).toMatchObject({ workspace: 'ws-1' });
  expect(place('session look ai-news')).toMatchObject({ workspace: 'ws-1' });
  expect(place('open file:///Users/ada/Agents/Ada/roadmap.html')).toEqual({ kind: 'open', href: 'file:///Users/ada/Agents/Ada/roadmap.html', workspace: 'ws-1' });
  expect(asked).toHaveLength(4);
  expect(place('messages decide later p-1')).toEqual({ kind: 'messages', choice: 'later', ids: ['p-1'] });
  expect(place('responsibility pause sync')).toEqual({ kind: 'responsibility', verb: 'pause', name: 'sync' });
  expect(asked, 'never asked for a click that needs no workspace').toHaveLength(4);
  expect(place('messages decide start p-1', () => null)).toEqual({ kind: 'messages', choice: 'start', ids: ['p-1'] });
});

test('opens a session only on a slash command it builds, and hands one with no launcher back to run by hand', () => {
  expect(startTalk('look', 'no-such-job', undefined, [])).toEqual({ status: 'failed', line: 'Nothing to talk through for no-such-job.' });
  expect(startTalk('discuss', 'not-a-ref', undefined, []).status).toBe('failed');
  // No launchers, so the test never opens a tab in the cmux it may be running inside.
  const discuss = startTalk('discuss', 'task:lo-1', undefined, []);
  expect(discuss.status).toBe('requested');
  expect(discuss.line).toContain('talk-discuss-task-lo-1.prompt');
});

test('opens only the home’s folder and its projects’', () => {
  const data = { folder: 'file:///Users/ada/Agents/Ada', projects: [{ folder: 'file:///Users/ada/Agents/Ada/projects/x' }] };
  expect(folderIn('file:///Users/ada/Agents/Ada/projects/x', data)).toBe('/Users/ada/Agents/Ada/projects/x');
  expect(folderIn('file:///Users/ada/Agents/Ada', data)).toBe('/Users/ada/Agents/Ada');
  expect(folderIn('file:///Users/ada/Downloads', data)).toBeNull();
  expect(folderIn('file:///Users/ada/Agents/Ada', null)).toBeNull();
});

test('opens only a file inside the home, a link out of it included', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'clicks-')));
  const home = join(root, 'Ada');
  try {
    mkdirSync(join(home, 'projects', 'x', 'tasks'), { recursive: true });
    writeFileSync(join(home, 'projects', 'x', 'tasks', 'x-001 #1.md'), '# Task');
    writeFileSync(join(root, 'outside.md'), '# Not the home’s');
    symlinkSync(join(root, 'outside.md'), join(home, 'link.md'));
    const url = (path: string) => pathToFileURL(path).href;
    expect(fileIn(url(join(home, 'projects', 'x', 'tasks', 'x-001 #1.md')), home)).toBe(join(home, 'projects', 'x', 'tasks', 'x-001 #1.md'));
    expect(fileIn(`${url(join(home, 'projects', 'x', 'tasks', 'x-001 #1.md'))}#today`, home), 'an address part is no part of the path').not.toBeNull();
    expect(fileIn(url(join(root, 'outside.md')), home)).toBeNull();
    expect(fileIn(url(join(home, 'link.md')), home), 'a link that leads out').toBeNull();
    expect(fileIn(url(join(home, 'projects')), home), 'a folder is no file').toBeNull();
    expect(fileIn(url(join(home, 'missing.md')), home)).toBeNull();
    expect(fileIn(`${url(home)}/../outside.md`, home)).toBeNull();
    expect(fileIn(url(`${home}-evil/x.md`), home)).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
