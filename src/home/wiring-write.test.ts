import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { SETUP_ANSWERS_FLAG, WIRING_WRITE_FLAG } from '@/hooks/policy';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';

/** Its own throwaway home, pinned before the tool resolves paths, so nothing lands in a real checkout. */
const HOME = realpathSync(mkdtempSync(resolve(tmpdir(), 'wiring-write-')));
const OUTSIDE = realpathSync(mkdtempSync(resolve(tmpdir(), 'wiring-outside-')));
const PRELOAD_HOME = process.env.AGENT_HOME;
process.env.AGENT_HOME = HOME;

let writeWiring: typeof import('@/home/tool').writeWiring;

beforeAll(async () => {
  mkdirSync(resolve(HOME, RUNTIME_DIR), { recursive: true });
  writeFileSync(resolve(HOME, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
  ({ writeWiring } = await import('@/home/tool'));
});

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  rmSync(OUTSIDE, { recursive: true, force: true });
  if (PRELOAD_HOME === undefined) delete process.env.AGENT_HOME;
  else process.env.AGENT_HOME = PRELOAD_HOME;
});

describe('wiring_write', () => {
  test('writes a wiring file whole, making its folders, and says whether it was new', () => {
    expect(writeWiring('.claude/rules/acme.md', '# Acme\n')).toEqual({
      path: '.claude/rules/acme.md',
      bytes: 7,
      created: true
    });
    expect(readFileSync(resolve(HOME, '.claude', 'rules', 'acme.md'), 'utf-8')).toBe('# Acme\n');
    expect(writeWiring('.mcp.json', '{"mcpServers":{}}\n').created).toBe(true);
    expect(writeWiring('.mcp.json', '{"mcpServers":{"acme":{}}}\n').created).toBe(false);
  });

  test('refuses a file outside the wiring and any way out of the home, judging an absolute path by where it lands', () => {
    expect(() => writeWiring('SOUL.md', '# Soul\n')).toThrow("isn't part of the home's wiring");
    expect(() => writeWiring('.claude/../SOUL.md', '# Soul\n')).toThrow("isn't part of the home's wiring");
    expect(() => writeWiring('../elsewhere/.claude/x.md', 'x')).toThrow("isn't part of the home's wiring");
    expect(() => writeWiring(resolve(OUTSIDE, '.claude', 'x.md'), 'x')).toThrow("isn't part of the home's wiring");
    expect(existsSync(resolve(HOME, 'SOUL.md'))).toBe(false);
    expect(() => writeWiring('.mcp.json/servers.json', '{}')).toThrow("isn't part of the home's wiring");
    expect(writeWiring(resolve(HOME, '.claude', 'abs.md'), 'x').path).toBe('.claude/abs.md');
  });

  test('refuses a wiring folder that is a link out of the home', () => {
    symlinkSync(OUTSIDE, resolve(HOME, '.codex'));
    expect(() => writeWiring('.codex/config.toml', 'x = 1\n')).toThrow("isn't part of the home's wiring");
    expect(existsSync(resolve(OUTSIDE, 'config.toml'))).toBe(false);
  });

  test('refuses JSON that does not parse, and leaves the file as it was', () => {
    writeWiring('.claude/settings.json', '{"permissions":{}}\n');
    expect(() => writeWiring('.claude/settings.json', '{"permissions":')).toThrow('would not be valid JSON');
    expect(readFileSync(resolve(HOME, '.claude', 'settings.json'), 'utf-8')).toBe('{"permissions":{}}\n');
  });

  test('is offered only where the host asks first: Antigravity, and a Codex home whose registration says so', () => {
    const probe = resolve(OUTSIDE, 'tools.ts');
    const source = resolve(import.meta.dir, 'tool.ts');
    writeFileSync(
      probe,
      `const { tools } = await import(${JSON.stringify(source)});\nconsole.log(tools.map((tool) => tool.name).join());\n`
    );
    const offered = (...args: string[]): string[] =>
      spawnSync(process.execPath, [probe, ...args], { encoding: 'utf-8' }).stdout.trim().split(',');
    expect(offered()).toContain('codex_setup');
    expect(offered()).not.toContain('wiring_write');
    expect(offered(WIRING_WRITE_FLAG)).toContain('wiring_write');
    expect(offered('--home-from-roots')).toContain('wiring_write');
    // A home wired before the setup tool has no prompt for it, so the wiring tool's flag never brings it along.
    expect(offered(WIRING_WRITE_FLAG)).not.toContain('setup_answers');
    expect(offered(SETUP_ANSWERS_FLAG)).toContain('setup_answers');
  });
});
