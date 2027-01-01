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

test('a file whose archive name is taken while it compiles waits in the inbox, never archived where no article cites it', async () => {
  writeFileSync(join(inbox, 'receipt.txt'), 'mine');
  const item = await pickNext();
  expect(item?.prompt).toContain('raw/archive/inbox/receipt.txt');
  writeFileSync(join(archive, 'receipt.txt'), "another session's");
  await expect(markComplete(item?.itemId ?? '')).rejects.toThrow('receipt.txt was taken');
  expect(readdirSync(inbox)).toEqual(['receipt.txt']);
  const again = await pickNext();
  expect(again?.prompt).toContain('raw/archive/inbox/receipt-2.txt');
  await markComplete(again?.itemId ?? '');
  expect(readFileSync(join(archive, 'receipt-2.txt'), 'utf-8')).toBe('mine');
});

test('sessions capturing under one title at once each keep a file', async () => {
  const script = `import { capture } from ${JSON.stringify(join(import.meta.dir, 'capture.ts'))};
    await Bun.sleep(Number(process.argv[2]) - Date.now());
    await capture({ text: process.argv[3], title: 'Standup' });`;
  const path = join(home, 'capture-once.ts');
  writeFileSync(path, script);
  const at = String(Date.now() + 2_000);
  const notes = ['Ada', 'Grace', 'Lin', 'Sam', 'Noor', 'Kai'];
  const sessions = notes.map((text) =>
    Bun.spawn([process.execPath, path, at, text], { cwd: join(import.meta.dir, '..', '..'), env: { ...process.env, AGENT_HOME: home } })
  );
  expect(await Promise.all(sessions.map(({ exited }) => exited))).toEqual(notes.map(() => 0));
  const bodies = readdirSync(inbox).map((name) => readFileSync(join(inbox, name), 'utf-8').trim().split('\n').at(-1) ?? '');
  expect(bodies.toSorted()).toEqual(notes.toSorted());
}, 20_000);
