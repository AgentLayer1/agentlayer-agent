import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUNTIME_DIR, pluginName } from '@/shared/naming';
import { capture } from './capture';
import { markComplete, pickNext } from './compile';

const preload = process.env.AGENT_HOME;
const home = mkdtempSync(join(tmpdir(), 'capture-inbox-'));
const inbox = join(home, 'knowledge', 'raw', 'inbox');
const archive = join(home, 'knowledge', 'raw', 'archive', 'inbox');

beforeAll(() => {
  process.env.AGENT_HOME = home;
  mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(home, RUNTIME_DIR, 'version.json'), JSON.stringify({ plugin: pluginName() }));
});

afterAll(() => {
  process.env.AGENT_HOME = preload;
  rmSync(home, { recursive: true, force: true });
});

test('notes with one title captured together each keep a file, and the same note twice keeps one', async () => {
  const captured = await Promise.all(
    ['Ada opens the launch', 'Grace moves the launch', 'Grace moves the launch'].map((text) => capture({ text, title: 'Meeting notes' }))
  );
  expect(captured.map(({ duplicate }) => duplicate)).toEqual([false, false, true]);
  expect(captured.slice(0, 2).map(({ path }) => readFileSync(path, 'utf-8').trim().split('\n').at(-1))).toEqual([
    'Ada opens the launch',
    'Grace moves the launch'
  ]);
  readdirSync(inbox).forEach((name) => rmSync(join(inbox, name)));
});

test('a file dropped again under an old name is archived beside the first, where its article cites it', async () => {
  const compile = async (body: string): Promise<string> => {
    writeFileSync(join(inbox, 'statement.txt'), body);
    const item = await pickNext();
    await markComplete(item?.itemId ?? '');
    return item?.prompt ?? '';
  };
  await compile('January');
  expect(await compile('February')).toContain('raw/archive/inbox/statement-2.txt');
  expect(readFileSync(join(archive, 'statement.txt'), 'utf-8')).toBe('January');
  expect(readFileSync(join(archive, 'statement-2.txt'), 'utf-8')).toBe('February');
});
