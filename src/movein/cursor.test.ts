import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { FOLDERS } from '@/config';
import type { SessionStores } from '@/hosts/sessions';
import { cursorStores, listCursorChats, type CursorStores } from '@/movein/cursor';
import { importHistory } from '@/movein/import';
import { scanHistory } from '@/movein/scan';
import { readMoveIn, stateFile, writeMoveIn } from '@/movein/state';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const NOW = new Date('2026-12-13T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (daysAgo: number): number => NOW.getTime() - daysAgo * DAY;

let root = '';
let user = '';
let acme = '';
let cursor: CursorStores;
let stores: SessionStores;

const write = (path: string, body: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};

const json = (path: string, value: unknown): void => write(path, JSON.stringify(value));

type Line = readonly ['user' | 'assistant', string];

const transcript = (store: string, slug: string, id: string, lines: readonly Line[]): void =>
  write(
    join(store, 'projects', slug, 'agent-transcripts', id, `${id}.jsonl`),
    lines
      .map(([role, text]) =>
        JSON.stringify({
          role,
          message: {
            content: [
              { type: 'text', text },
              { type: 'tool_use', name: 'Shell' }
            ]
          }
        })
      )
      .join('\n')
  );

const query = (text: string): string =>
  `<timestamp>Monday, Dec 7, 2026, 2:05 PM (UTC+8)</timestamp>\n<user_query>\n${text}\n</user_query>`;

const editorPath = (): string => join(cursor.editor, 'globalStorage', 'state.vscdb');

const database = (path: string, rows: Record<string, unknown>, items: Record<string, unknown> = {}): void => {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.run('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE, value BLOB)');
  db.run('CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE, value BLOB)');
  const insert = (table: string) => (entry: [string, unknown]) =>
    db.query(`INSERT INTO ${table} VALUES (?, ?)`).run(entry[0], Buffer.from(JSON.stringify(entry[1])));
  Object.entries(rows).forEach(insert('cursorDiskKV'));
  Object.entries(items).forEach(insert('ItemTable'));
  db.close();
};

const workspace = (fsPath: string) => ({ workspaceIdentifier: { id: 'w', uri: { fsPath } } });

const list = () => listCursorChats(cursor);
const chat = (id: string) => list().chats.find((entry) => entry.id === id);
const said = (id: string): string[] => (chat(id)?.read() ?? []).map((turn) => `${turn.role}: ${turn.text}`);

const options = () => ({ stores, cursor, userHome: user, tempRoots: [join(root, 'tmp')] });
const scan = () => scanHistory(options());
const run = (mode: 'estimate' | 'run', folders: string[], memory: string[] = []) =>
  importHistory({ folders, memory, mode, now: NOW, ...options() });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cursor-')));
  user = join(root, 'u');
  acme = join(user, 'dev', 'acme');
  mkdirSync(join(acme, '.git'), { recursive: true });
  cursor = cursorStores(user);
  stores = {
    claude: join(user, '.claude', 'projects'),
    codex: join(user, '.codex'),
    antigravity: join(user, '.gemini', 'antigravity-cli')
  };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(join(FOLDERS.INBOX_RAW, 'history'), { recursive: true, force: true });
  rmSync(stateFile(), { force: true });
});

describe("the editor's database", () => {
  test('reads a chat in its own order, without tool calls, thinking or a message it rewound', () => {
    database(editorPath(), {
      'composerData:e1': {
        name: 'Invoice export',
        createdAt: at(9),
        lastUpdatedAt: at(8),
        ...workspace(acme),
        fullConversationHeadersOnly: ['b2', 'b9', 'b3', 'b1'].map((bubbleId) => ({ bubbleId }))
      },
      'bubbleId:e1:b1': { type: 2, text: 'Done.', modelInfo: { modelName: 'some-model' } },
      'bubbleId:e1:b2': { type: 1, text: 'add the export' },
      'bubbleId:e1:b3': { type: 2, text: '', toolFormerData: { name: 'edit_file_v2' } },
      'bubbleId:e1:gone': { type: 1, text: 'rewound' }
    });
    expect(said('e1')).toEqual(['user: add the export', 'assistant: Done.']);
    expect(chat('e1')).toMatchObject({ title: 'Invoice export', cwd: acme, created: at(9), modified: at(8) });
  });

  test('reads a chat whose order is in numbered chunks, up to the count', () => {
    database(editorPath(), {
      'composerData:e2': {
        ...workspace(acme),
        fullConversationHeadersOnly: [],
        headerLog: { chunkCount: 2, count: 2 }
      },
      'composerConvHeaders:e2:000000': [{ bubbleId: 'b2' }],
      'composerConvHeaders:e2:000001': [{ bubbleId: 'b1' }, { bubbleId: 'b3' }],
      'composerConvHeaders:e2:000002': [{ bubbleId: 'b3' }],
      'bubbleId:e2:b1': { type: 2, text: 'second' },
      'bubbleId:e2:b2': { type: 1, text: 'first' },
      'bubbleId:e2:b3': { type: 1, text: 'left over' }
    });
    expect(said('e2')).toEqual(['user: first', 'assistant: second']);
  });

  test('reads a chat from before messages had rows of their own', () => {
    database(editorPath(), {
      'composerData:e3': {
        ...workspace(acme),
        conversation: [
          { type: 1, text: 'hi' },
          { type: 2, text: 'hello' }
        ]
      }
    });
    expect(said('e3')).toEqual(['user: hi', 'assistant: hello']);
  });

  test("finds a chat's folder in the chat list, then in its workspace's own database", () => {
    const bubbles = { fullConversationHeadersOnly: [{ bubbleId: 'b1' }] };
    database(
      editorPath(),
      { 'composerData:listed': bubbles, 'composerData:older': bubbles, 'composerData:lost': bubbles },
      { 'composer.composerHeaders': { allComposers: [{ composerId: 'listed', name: 'Listed', ...workspace(acme) }] } }
    );
    const dir = join(cursor.editor, 'workspaceStorage', 'abc');
    json(join(dir, 'workspace.json'), { folder: `file://${acme}` });
    database(join(dir, 'state.vscdb'), {}, { 'composer.composerData': { allComposers: [{ composerId: 'older' }] } });
    expect(chat('listed')).toMatchObject({ cwd: acme, title: 'Listed' });
    expect(chat('older')?.cwd).toBe(acme);
    expect(chat('lost')?.cwd).toBeNull();
    expect(scan().skipped).toEqual([{ folder: '', reason: 'no folder', sessions: 1 }]);
  });

  test("leaves out drafts, subagents and a cloud agent's stub", () => {
    const bubbles = { ...workspace(acme), fullConversationHeadersOnly: [{ bubbleId: 'b1' }] };
    database(editorPath(), {
      'composerData:draft': workspace(acme),
      'composerData:a-child': bubbles,
      'composerData:bc-1': bubbles,
      'composerData:parent': { ...bubbles, subagentComposerIds: ['a-child'] }
    });
    expect(list().chats.map((entry) => entry.id)).toEqual(['parent']);
  });

  test('sees the newest rows while Cursor is still running', () => {
    database(editorPath(), {});
    const running = new Database(editorPath());
    running.run('PRAGMA journal_mode = WAL');
    running
      .query('INSERT INTO cursorDiskKV VALUES (?, ?)')
      .run('composerData:live', JSON.stringify({ ...workspace(acme), conversation: [{ type: 1, text: 'just now' }] }));
    expect(said('live')).toEqual(['user: just now']);
    running.close();
  });

  test('reads a database Cursor closed cleanly, with no write-ahead log left beside it', () => {
    database(editorPath(), { 'composerData:closed': { ...workspace(acme), conversation: [{ type: 1, text: 'bye' }] } });
    const closing = new Database(editorPath());
    closing.run('PRAGMA journal_mode = WAL');
    closing.close();
    ['-wal', '-shm'].forEach((suffix) => rmSync(`${editorPath()}${suffix}`, { force: true }));
    expect(list().unread).toEqual([]);
    expect(said('closed')).toEqual(['user: bye']);
  });

  test('says so when the database is damaged, and still lists the rest', () => {
    write(editorPath(), 'not a database, only text that is long enough to be read as a header'.repeat(20));
    transcript(cursor.home, 'x', 't1', [['user', query('hello')]]);
    const { unread, chats } = list();
    expect(unread.map((entry) => entry.path)).toEqual([editorPath()]);
    expect(chats.map((entry) => entry.id)).toEqual(['t1']);
  });
});

describe('text copies', () => {
  test("keeps what was typed and said, and drops the tags, Cursor's context, redactions and subagents", () => {
    json(join(cursor.home, 'chats', 'md5', 't1', 'meta.json'), { cwd: acme, title: 'CLI chat', updatedAtMs: at(3) });
    transcript(cursor.home, 'slug', 't1', [
      ['user', '<user_info>\nOS: darwin\n</user_info>'],
      ['user', query('fix the header')],
      ['assistant', 'Looking.\n\n[REDACTED]'],
      ['assistant', '[REDACTED]']
    ]);
    write(join(cursor.home, 'projects', 'slug', 'agent-transcripts', 't1', 'subagents', 's1.jsonl'), '{}');
    expect(said('t1')).toEqual(['user: fix the header', 'assistant: Looking.']);
    expect(chat('t1')).toMatchObject({ title: 'CLI chat', cwd: acme, modified: at(3) });
    expect(list().chats).toHaveLength(1);
  });

  test('keeps a message that opens with markup of its own', () => {
    transcript(cursor.home, 'slug', 't1', [
      ['user', query('hello')],
      ['user', '<Button> renders twice']
    ]);
    expect(said('t1')).toEqual(['user: hello', 'user: <Button> renders twice']);
  });

  test.each(['agent-host', 'agent-host-daemon'])("reads Grok Build's %s", (name) => {
    const host = join(user, '.grok', name);
    json(join(host, 'sessions', 'g1', 'meta.json'), {
      title: 'After the rename',
      createdAtMs: at(2),
      updatedAtMs: at(1),
      workspacePaths: [acme]
    });
    transcript(host, 'slug', 'g1', [['user', query('carry on')]]);
    expect(chat('g1')).toMatchObject({ title: 'After the rename', cwd: acme, created: at(2), modified: at(1) });
    expect(said('g1')).toEqual(['user: carry on']);
  });

  test.skipIf(process.platform === 'win32')('finds the folder from the directory name when nothing else names it', () => {
    const dashed = join(user, 'dev', 'acme-web.site');
    mkdirSync(dashed, { recursive: true });
    const slug = (path: string) => path.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    transcript(cursor.home, slug(dashed), 't2', [['user', 'hi']]);
    transcript(cursor.home, slug(join(user, 'dev', 'removed')), 't3', [['user', 'hi']]);
    expect(chat('t2')?.cwd).toBe(dashed);
    expect(chat('t3')?.cwd).toBeNull();
  });
});

describe('moving Cursor in', () => {
  const editorChat = (id: string, daysAgo: number, reply: string): Record<string, unknown> => ({
    [`composerData:${id}`]: {
      name: `Chat ${id}`,
      lastUpdatedAt: at(daysAgo),
      ...workspace(acme),
      conversation: [
        { type: 1, text: `ask ${id}` },
        { type: 2, text: reply }
      ]
    }
  });

  test('a chat in several stores goes in once, in its fullest copy', () => {
    database(editorPath(), editorChat('both', 5, 'The whole answer, with every step.'));
    transcript(cursor.home, 'slug', 'both', [['user', query('ask both')], ['assistant', '[REDACTED]']]);
    expect(scan().folders).toMatchObject([{ folder: acme, hosts: ['cursor'], sessions: 1 }]);
    run('run', [acme]);
    const folder = join(FOLDERS.INBOX_RAW, 'history', 'acme');
    expect(readdirSync(folder)).toEqual(['full-2026-12-13.md']);
    const note = readFileSync(join(folder, 'full-2026-12-13.md'), 'utf-8');
    expect(note).toContain('hosts: [cursor]');
    expect(note).toContain('Chat both\ncursor');
    expect(note).toContain('**Agent:** The whole answer, with every step.');
    expect(note.match(/\*\*You:\*\* ask both/g)).toHaveLength(1);
  });

  test('a chat carried on in Grok Build keeps both the old answers and the new messages', () => {
    database(editorPath(), editorChat('both', 20, 'The whole answer, with every step spelled out at length.'));
    const [, app = ''] = cursor.agentHosts;
    transcript(app, 'slug', 'both', [
      ['user', query('ask  both')],
      ['assistant', '[REDACTED]'],
      ['user', query('one more thing')],
      ['assistant', 'Added.']
    ]);
    expect(said('both')).toEqual([
      'user: ask both',
      'assistant: The whole answer, with every step spelled out at length.',
      'user: one more thing',
      'assistant: Added.'
    ]);
  });

  test('a folder already imported from Claude Code still brings its older Cursor chats, once', () => {
    writeMoveIn({ pending: null, imported: { [acme]: { through: at(1), at: '2026-12-12' } }, memory: {} });
    database(editorPath(), editorChat('old', 60, 'Done.'));
    expect(run('run', [acme]).folders[0]?.sessions).toMatchObject({ full: 1, alreadyImported: 0 });
    expect(readMoveIn().imported[acme]).toEqual({ through: at(1), cursor: at(60), worktrees: true, at: '2026-12-13' });
    expect(run('run', [acme]).folders[0]?.sessions).toMatchObject({ full: 0, alreadyImported: 1 });
  });

  test("an import past a store it couldn't open leaves the watermark, so the next one looks again", () => {
    write(editorPath(), 'not a database, only text that is long enough to be read as a header'.repeat(20));
    json(join(cursor.home, 'chats', 'md5', 't1', 'meta.json'), { cwd: acme, updatedAtMs: at(3) });
    transcript(cursor.home, 'slug', 't1', [['user', query('hello')]]);
    const outcome = run('run', [acme]);
    expect(outcome.unread).toHaveLength(1);
    expect(outcome.folders[0]?.sessions.full).toBe(1);
    expect(readMoveIn().imported[acme]?.cursor).toBeUndefined();
  });

  test("brings the operator's own rule files", () => {
    const rule = join(cursor.home, 'rules', 'style.mdc');
    write(rule, 'Always use pnpm.');
    expect(scan().memory).toEqual([{ host: 'cursor', path: rule, bytes: 16 }]);
    const [written] = run('run', [], [rule]).written;
    expect(readFileSync(written ?? '', 'utf-8')).toContain('Always use pnpm.');
  });

  test('a computer with no Cursor adds nothing', () => {
    expect(list()).toEqual({ chats: [], unread: [] });
  });
});
