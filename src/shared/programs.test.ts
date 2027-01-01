import { bashNote, startable, unixProgram } from '@/shared/programs';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'programs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const shim = (name: string, line: string): string => {
  writeFileSync(join(dir, name), `@ECHO off\r\n${line}\r\n`);
  return join(dir, name);
};
const windows = (found: Record<string, string>) => ({
  platform: 'win32' as const,
  which: (name: string) => found[name] ?? null
});

describe('startable', () => {
  test('leaves a command alone off Windows, and a real program there', () => {
    expect(startable(['codex', 'mcp'], { platform: 'darwin', which: () => '/x/codex.cmd' })).toEqual(['codex', 'mcp']);
    expect(startable(['codex', 'mcp'], windows({ codex: 'C:\\bin\\codex.exe' }))).toEqual([
      'C:\\bin\\codex.exe',
      'mcp'
    ]);
    expect(startable(['codex'], windows({}))).toEqual(['codex']);
  });

  test('runs the script behind an npm or a pnpm shim with Node, its arguments as given', () => {
    const npm = shim('codex.cmd', '"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*');
    const pnpm = shim('other.cmd', '"%~dp0\\node.exe"  "%~dp0\\global\\codex.js" %*');
    const at = (script: string): string => win32.join(win32.dirname(npm), script);
    const args = ['-c', 'store="auto"'] as const;
    expect(startable(['codex', ...args], windows({ codex: npm, node: 'C:\\node.exe' }))).toEqual([
      'C:\\node.exe',
      at('node_modules\\@openai\\codex\\bin\\codex.js'),
      ...args
    ]);
    expect(startable(['codex'], windows({ codex: pnpm }))).toEqual(['node', at('global\\codex.js')]);
  });
});

test('a job finds the Unix programs Git for Windows brings, wherever on PATH its git is', () => {
  const root = 'C:\\Program Files\\Git';
  const exists = (path: string): boolean => path === `${root}\\usr\\bin\\grep.exe`;
  for (const git of ['cmd', 'bin', 'mingw64\\bin'].map((folder) => `${root}\\${folder}\\git.exe`)) {
    const machine = { ...windows({ git }), exists };
    expect([unixProgram('sh', machine), unixProgram('grep', machine)]).toEqual([
      `${root}\\bin\\sh.exe`,
      `${root}\\usr\\bin\\grep.exe`
    ]);
    expect(bashNote(machine)).toContain(`${root}\\bin\\sh.exe`);
  }
  expect([unixProgram('sh', { platform: 'linux' }), unixProgram('grep', { platform: 'linux' })]).toEqual([
    '/bin/sh',
    'grep'
  ]);
});
