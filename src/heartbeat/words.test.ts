import { heartbeatWords } from '@/heartbeat/words';
import { hostChoiceOf } from '@/config';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "words' "));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('a home that opens in Claude Code is told of /heartbeat, the one way to run it there', () => {
  expect(heartbeatWords(home).start).toBe('run /heartbeat in a Claude Code tab');
});

test('a home that opens in Codex never is: it gets the Mac app where there is one, else a line to paste', () => {
  mkdirSync(dirname(hostChoiceOf(home)), { recursive: true });
  writeFileSync(hostChoiceOf(home), '{"sessions":"codex"}');
  const [app, terminal] = [heartbeatWords(home, () => true), heartbeatWords(home, () => false)];
  expect(app.start).toBe('choose Codex for this agent in Oppi for Mac');
  expect(terminal.start).toContain('heartbeat run --engine=codex )');
  expect(terminal.start, 'a quote in the path stays in it').toContain("words'\\'' ");
  expect(Object.values({ ...app, ...terminal }).join(' ')).not.toMatch(/\/heartbeat|Claude/);
});

test('no other line of the plugin spells it by hand, since it would be wrong in a home on another host', () => {
  const src = resolve(import.meta.dir, '..');
  // Claude Code's own row in the capability table, and the words themselves.
  const own = ['hosts/contract.ts', 'heartbeat/words.ts'];
  const spelled = readdirSync(src, { recursive: true, encoding: 'utf-8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => relative(src, join(src, name)).replaceAll('\\', '/'))
    .filter((name) => !own.includes(name))
    .flatMap((name) =>
      readFileSync(join(src, name), 'utf-8')
        .split('\n')
        .filter(
          (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /(?<![\w@.}])\/heartbeat\b(?!\/)|Claude Code tab/.test(line)
        )
        .map((line) => `${name}: ${line.trim()}`)
    );
  expect(spelled).toEqual([]);
});
