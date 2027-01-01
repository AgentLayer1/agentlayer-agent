import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { RUNTIME_DIR, pluginName } from '@/shared/naming';

const HOME = mkdtempSync(resolve(tmpdir(), 'prune-'));
const PRELOAD_HOME = process.env.AGENT_HOME;
process.env.AGENT_HOME = HOME;

const MEMORY = resolve(HOME, 'knowledge', 'memory');
const ARCHIVE = resolve(MEMORY, 'archive', 'decisions-2026-09.md');
let pruneMemory: typeof import('@/knowledge/prune').pruneMemory;

beforeAll(async () => {
  mkdirSync(resolve(MEMORY, 'archive'), { recursive: true });
  mkdirSync(resolve(HOME, RUNTIME_DIR), { recursive: true });
  writeFileSync(resolve(HOME, RUNTIME_DIR, 'version.json'), `${JSON.stringify({ plugin: pluginName() })}\n`);
  ({ pruneMemory } = await import('@/knowledge/prune'));
});

afterAll(() => {
  process.env.AGENT_HOME = PRELOAD_HOME;
  rmSync(HOME, { recursive: true, force: true });
});

describe('pruneMemory', () => {
  test('only dated Markdown files expire', async () => {
    const kept = ['2020-01-01.pdf', '2020-01-01.md.bak', 'notes.md'];
    const expired = ['2020-01-01.md', '2020-01-02-note.md'];
    const path = (name: string) => resolve(MEMORY, name);
    [...kept, ...expired].forEach((name) => writeFileSync(path(name), 'fixture'));
    await pruneMemory();
    expect([...kept, ...expired].filter((name) => existsSync(path(name)))).toEqual(kept);
  });

  test('an archived link to a daily file that is gone names the session log; a live one stays', async () => {
    const today = new Date().toLocaleDateString('sv-SE');
    writeFileSync(resolve(MEMORY, `${today}.md`), '# today\n');
    writeFileSync(
      ARCHIVE,
      `- 2026-09-01 — shipped. Detail in [[memory/2026-09-01]].\n- 2026-09-02 — aliased [[memory/2026-09-02|notes]].\n- today — [[memory/${today}]].\n`
    );
    await pruneMemory();
    expect(readFileSync(ARCHIVE, 'utf-8')).toBe(
      `- 2026-09-01 — shipped. Detail in the 2026-09-01 session log.\n- 2026-09-02 — aliased the 2026-09-02 session log.\n- today — [[memory/${today}]].\n`
    );
  });

  test('a link to a day this same run deletes is repointed in that run', async () => {
    writeFileSync(resolve(MEMORY, '2026-01-03.md'), '# an old day\n');
    writeFileSync(ARCHIVE, '- 2026-01-03 — see [[memory/2026-01-03]].\n');
    await pruneMemory();
    expect(readFileSync(ARCHIVE, 'utf-8')).toBe('- 2026-01-03 — see the 2026-01-03 session log.\n');
  });
});
