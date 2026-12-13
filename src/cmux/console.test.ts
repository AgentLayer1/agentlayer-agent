import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { FILES } from '@/config';
import { claimConsole, consolePlace, releaseConsole } from './console-claim';
import { parseLine } from './console';

const PLACE = { surfaceId: 'surface-1', workspaceId: 'workspace-1' };

afterEach(() => rmSync(FILES.CONSOLE, { force: true }));

describe("the console's grammar", () => {
  test("runs the sidebar's six actions", () => {
    expect(parseLine('messages decide start p-a1 --workspace=W-9')).toEqual({
      kind: 'messages',
      args: ['start', 'p-a1', '--workspace=W-9']
    });
    expect(parseLine('messages decide later n-3')).toEqual({ kind: 'messages', args: ['later', 'n-3'] });
    expect(parseLine('messages decide dismiss p-a1')).toEqual({ kind: 'messages', args: ['dismiss', 'p-a1'] });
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
    expect(parseLine('  responsibility resume weekly-goals  ')).toEqual({
      kind: 'responsibility',
      verb: 'resume',
      name: 'weekly-goals'
    });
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
      ''
    ].forEach((line) => expect(parseLine(line), line).toEqual({ kind: 'refused' }));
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
