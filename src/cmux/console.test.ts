import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { FILES } from '@/config';
import { claimConsole, consolePlace, releaseConsole } from './console-claim';
import { parseLine, shownLine, takeLines } from './console';

const PLACE = { surfaceId: 'surface-1', workspaceId: 'workspace-1' };

afterEach(() => rmSync(FILES.CONSOLE, { force: true }));

describe("the console's grammar", () => {
  test("runs the sidebar's actions", () => {
    expect(parseLine('messages decide start p-a1 --workspace=W-9')).toEqual({
      kind: 'messages',
      choice: 'start',
      id: 'p-a1',
      workspace: 'W-9'
    });
    expect(parseLine('messages decide later n-3')).toEqual({ kind: 'messages', choice: 'later', id: 'n-3' });
    expect(parseLine('messages decide dismiss p-a1')).toEqual({ kind: 'messages', choice: 'dismiss', id: 'p-a1' });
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
    expect(parseLine('session look ai-news --workspace=W-9')).toEqual({ kind: 'session', topic: 'look', ref: 'ai-news', workspace: 'W-9' });
    expect(parseLine('session turn-on weekly-goals')).toEqual({ kind: 'session', topic: 'turn-on', ref: 'weekly-goals' });
    expect(parseLine('session discuss task:lo-096')).toEqual({ kind: 'session', topic: 'discuss', ref: 'task:lo-096' });
    expect(parseLine('session discuss goal:week:2')).toEqual({ kind: 'session', topic: 'discuss', ref: 'goal:week:2' });
  });

  test('refuses everything else, so no line reaches a shell or another verb', () => {
    [
      'rm -rf ~',
      'messages decide start p-a1; rm -rf ~',
      'messages decide later p-a1 --workspace=W-9',
      'messages decide start p-a1 --workspace=$(whoami)',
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
      'session look ai-news --workspace=$(whoami)',
      ''
    ].forEach((line) => expect(parseLine(line), line).toEqual({ kind: 'refused' }));
  });
});

describe("the console's input", () => {
  test('a stray Escape, arrow key or typed word before a sent line is dropped, and the line still runs', () => {
    expect(takeLines('\x1bmessages decide later p-1\n').lines).toEqual(['messages decide later p-1']);
    expect(takeLines('\x1b[Ahello responsibility pause tasks --exact\r').lines).toEqual([
      'responsibility pause tasks --exact'
    ]);
  });

  test('a job whose name ends in "responsibility" keeps its whole line', () => {
    expect(takeLines('responsibility pause team-responsibility --exact\n').lines).toEqual([
      'responsibility pause team-responsibility --exact'
    ]);
  });

  test('a half line waits for the rest, and a line with nothing the sidebar sends is dropped', () => {
    expect(takeLines('messages decide la')).toEqual({ lines: [], rest: 'messages decide la' });
    expect(takeLines('ls -la\nmessages decide later p-1\nmore')).toEqual({
      lines: ['messages decide later p-1'],
      rest: 'more'
    });
  });

  test('an outcome reads as a mark, the time and its line', () => {
    expect(shownLine({ status: 'applied', line: 'Paused · Keep the tasks moving' }, '11:42')).toBe(
      '\x1b[32m✓\x1b[0m 11:42  Paused · Keep the tasks moving'
    );
  });
});

describe("the console's claim", () => {
  test('one console per home: a live owner keeps it, and only the owner gives it up', () => {
    expect(claimConsole(PLACE, process.pid)).toBeNull();
    expect(consolePlace()).toEqual(PLACE);
    expect(claimConsole({ surfaceId: 'surface-2', workspaceId: 'workspace-1' }, process.pid + 1)).toBe(process.pid);
    releaseConsole(process.pid + 1);
    expect(existsSync(FILES.CONSOLE), "another process can't release it").toBe(true);
    releaseConsole(process.pid);
    expect(consolePlace()).toBeNull();
  });

  test('a claim whose process is gone is taken over, and reads as no console until then', () => {
    const gone = 2 ** 22 + 17;
    writeFileSync(FILES.CONSOLE, JSON.stringify({ pid: gone, ...PLACE }));
    expect(consolePlace()).toBeNull();
    expect(claimConsole({ surfaceId: 'surface-3', workspaceId: 'workspace-2' }, process.pid)).toBeNull();
    expect(consolePlace()).toEqual({ surfaceId: 'surface-3', workspaceId: 'workspace-2' });
  });
});
