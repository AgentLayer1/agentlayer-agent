import { describe, expect, test } from 'bun:test';
import { parseLine } from './clicks';

describe("the grammar of the sidebar's clicks", () => {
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
    expect(parseLine('open file:///Users/ada/Agents/Ada/projects/x')).toEqual({ kind: 'open', href: 'file:///Users/ada/Agents/Ada/projects/x' });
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
      'open https://example.com',
      'open file:///Users/ada x',
      'open /Users/ada',
      'open',
      'session look ai-news --workspace=$(whoami)',
      ''
    ].forEach((line) => expect(parseLine(line), line).toEqual({ kind: 'refused' }));
  });
});
