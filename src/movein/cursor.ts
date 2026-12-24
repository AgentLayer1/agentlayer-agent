import type { HostName } from '@/hosts/contract';
import type { HostSession } from '@/hosts/sessions';
import type { TranscriptTurn } from '@/knowledge/types';
import { isoMs } from '@/shared/date';
import { isRecord, stringsOf, valueAt } from '@/shared/json-block';
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bytesOf, oneLine } from './render';

/**
 * Where a history came from. Cursor (Grok Build since 30 November 2026) is one to read from, never a host: the plugin
 * doesn't run inside it.
 */
export type HistorySource = HostName | 'cursor';

/**
 * A session as the move reads it, whichever agent kept it.
 */
export type HistorySession = Pick<HostSession, 'id' | 'title' | 'cwd' | 'branch' | 'lastActive' | 'turns'> & {
  host: HistorySource;
};

/**
 * Cursor's places on this computer. None is documented by its maker, so each is read defensively and a missing one adds
 * nothing.
 */
export interface CursorStores {
  /**
   * The editor's user folder, whose `globalStorage/state.vscdb` holds every chat up to the December 2026 switch.
   */
  editor: string;
  /**
   * `~/.cursor`: text copies of agent chats under `projects/`, and the old CLI's `chats/`.
   */
  home: string;
  /**
   * Grok Build's own stores, the CLI's and the desktop app's.
   */
  agentHosts: readonly string[];
}

const APP_DATA: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['Library', 'Application Support'],
  win32: ['AppData', 'Roaming']
};

export const cursorStores = (userHome: string): CursorStores => ({
  editor: join(userHome, ...(APP_DATA[process.platform] ?? ['.config']), 'Cursor', 'User'),
  home: join(userHome, '.cursor'),
  agentHosts: ['agent-host', 'agent-host-daemon'].map((name) => join(userHome, '.grok', name))
});

/**
 * One store's copy of a chat. The same chat is often in several, and not always whole in each.
 */
interface ChatCopy {
  id: string;
  file: string;
  title: string | null;
  cwd: string | null;
  /**
   * Epoch ms as the store recorded them; null when it recorded none.
   */
  created: number | null;
  updated: number | null;
  /**
   * The most conversation text it can hold, in bytes, without reading it.
   */
  textBytes: number;
  read: () => TranscriptTurn[];
}

/**
 * A chat with its copies merged. Its turns are read only when asked for.
 */
export interface CursorChat {
  id: string;
  file: string;
  title: string | null;
  cwd: string | null;
  created: number;
  modified: number;
  textBytes: number;
  read: () => TranscriptTurn[];
}

export interface CursorListing {
  chats: CursorChat[];
  /**
   * Stores that are there but couldn't be opened, so their chats are missing from the list.
   */
  unread: { path: string; reason: string }[];
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

const time = (value: unknown): number | null => (typeof value === 'number' && value > 0 ? value : null);

const parse = (raw: unknown): unknown => {
  const source = raw instanceof Uint8Array ? new TextDecoder().decode(raw) : raw;
  if (typeof source !== 'string') {
    return null;
  }
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
};

const readJson = (path: string): unknown => {
  try {
    return parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
};

const entries = (path: string): string[] => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};

const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

// ── The editor's database ────────────────────────────────────────────

const BUSY_MS = 5_000;

const openReadOnly = (name: string): Database => {
  const db = new Database(name, { readonly: true });
  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_MS}`);
    db.query('SELECT count(*) FROM sqlite_schema').get();
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
};

/**
 * SQLite can't open a write-ahead-log database read-only once its log is gone, which is how Cursor leaves it on quitting.
 * Only then is it opened as immutable: while Cursor runs, that would skip its newest rows.
 */
const openStore = (path: string): Database => {
  try {
    return openReadOnly(path);
  } catch (err) {
    if (existsSync(`${path}-wal`)) {
      throw err;
    }
    return openReadOnly(`${pathToFileURL(path).href}?immutable=1`);
  }
};

const withDatabase = <Result>(path: string, use: (db: Database) => Result): Result => {
  const db = openStore(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
};

const hasTable = (db: Database, name: string): boolean =>
  db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== null;

/**
 * The rows whose key starts with `prefix`, one at a time and by key range: the range uses the key's index, where a LIKE
 * would read every row of a database that can be tens of gigabytes.
 */
function* rowsUnder(db: Database, prefix: string): Generator<{ key: string; value: unknown }> {
  const end = `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`;
  const rows = db
    .query('SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ? ORDER BY key')
    .iterate(prefix, end);
  for (const row of rows) {
    if (isRecord(row) && typeof row.key === 'string') {
      yield { key: row.key, value: parse(row.value) };
    }
  }
}

const valueOf = (db: Database, table: 'ItemTable' | 'cursorDiskKV', key: string): unknown => {
  if (!hasTable(db, table)) {
    return null;
  }
  const row = db.query(`SELECT value FROM ${table} WHERE key = ?`).get(key);
  return isRecord(row) ? parse(row.value) : null;
};

const localPath = (uri: unknown): string | null => {
  const value = text(uri);
  if (value === null || !value.startsWith('file:')) {
    return value;
  }
  try {
    return fileURLToPath(value);
  } catch {
    return null;
  }
};

const pathOf = (uri: unknown): string | null =>
  text(valueAt(uri, 'fsPath')) ?? localPath(valueAt(uri, 'external')) ?? localPath(uri);

/**
 * The folder a chat's record names. A multi-folder workspace names a `.code-workspace` file instead, so the repository
 * it worked in comes first there.
 */
const folderIn = (record: Record<string, unknown>): string | null => {
  const workspaceFile = pathOf(valueAt(record, 'workspaceIdentifier', 'configPath'));
  return (
    pathOf(valueAt(record, 'workspaceIdentifier', 'uri')) ??
    text(records(record.trackedGitRepos)[0]?.repoPath) ??
    (workspaceFile?.endsWith('.code-workspace') ? dirname(workspaceFile) : null)
  );
};

interface Heads {
  byId: Map<string, Record<string, unknown>>;
  subagents: Set<string>;
}

/**
 * The chat list, which often knows a chat's folder and title when the chat's own record doesn't. Cursor has moved it
 * twice, and an upgraded install keeps the older one too.
 */
const chatHeads = (db: Database): Heads => {
  const table = hasTable(db, 'composerHeaders') ? db.query('SELECT * FROM composerHeaders').all().filter(isRecord) : [];
  const listed = [
    ...records(valueAt(valueOf(db, 'ItemTable', 'composer.composerHeaders'), 'allComposers')),
    ...records(valueAt(valueOf(db, 'cursorDiskKV', 'composerHeaders'), 'allComposers')),
    ...table.map((row) => parse(row.value)).filter(isRecord)
  ];
  return {
    byId: new Map(listed.flatMap((head) => (text(head.composerId) ? [[String(head.composerId), head] as const] : []))),
    subagents: new Set(table.filter((row) => row.isSubagent === 1).map((row) => String(row.composerId)))
  };
};

/**
 * The folder of each chat that only its workspace's own database lists, as Cursor kept them before 3.0.
 */
const workspaceFolders = (editor: string): Map<string, string> =>
  new Map(
    entries(join(editor, 'workspaceStorage')).flatMap((id) => {
      const dir = join(editor, 'workspaceStorage', id);
      const folder = localPath(valueAt(readJson(join(dir, 'workspace.json')), 'folder'));
      const path = join(dir, 'state.vscdb');
      if (folder === null || !existsSync(path)) {
        return [];
      }
      try {
        const list = withDatabase(path, (db) => valueOf(db, 'ItemTable', 'composer.composerData'));
        const ids = [
          ...records(valueAt(list, 'allComposers')).flatMap((head) => text(head.composerId) ?? []),
          ...stringsOf(valueAt(list, 'selectedComposerIds'))
        ];
        return ids.map((chat) => [chat, folder] as const);
      } catch {
        return [];
      }
    })
  );

const COMPOSER = 'composerData:';

const ROLES = new Map<unknown, TranscriptTurn['role']>([
  [1, 'user'],
  [2, 'assistant'],
  ['user', 'user'],
  ['ai', 'assistant']
]);

const asTurn = (bubble: Record<string, unknown>): TranscriptTurn[] => {
  const said = text(bubble.text)?.trim();
  const role = ROLES.get(bubble.type);
  return said && role ? [{ role, text: said }] : [];
};

/**
 * A chat's messages in the order it shows them. The order is a list of message ids, inline or in numbered chunks, and
 * a message it leaves out was rewound or edited away. With no list, the messages go by time.
 */
const readEditorChat = (path: string, id: string): TranscriptTurn[] =>
  withDatabase(path, (db) => {
    const chat = valueOf(db, 'cursorDiskKV', `${COMPOSER}${id}`);
    const inline = records(valueAt(chat, 'conversation'));
    if (inline.length) {
      return inline.flatMap(asTurn);
    }
    const listed = records(valueAt(chat, 'fullConversationHeadersOnly'));
    // Chunks and entries past the counts are left over from before a rewind.
    const upTo = (count: string): number => Number(valueAt(chat, 'headerLog', count) ?? Number.POSITIVE_INFINITY);
    const order = listed.length
      ? listed
      : [...rowsUnder(db, `composerConvHeaders:${id}:`)]
          .slice(0, upTo('chunkCount'))
          .flatMap(({ value }) => records(value))
          .slice(0, upTo('count'));
    const prefix = `bubbleId:${id}:`;
    // Kept as turns, not rows: a row carries its tool's whole output, and a long chat's can run to hundreds of megabytes.
    const messages = new Map<string, { at: number; turns: TranscriptTurn[] }>();
    for (const { key, value } of rowsUnder(db, prefix)) {
      if (isRecord(value)) {
        messages.set(key.slice(prefix.length), { at: isoMs(String(value.createdAt)), turns: asTurn(value) });
      }
    }
    return order.length
      ? order.flatMap((head) => messages.get(String(head.bubbleId))?.turns ?? [])
      : [...messages.values()].sort((first, second) => first.at - second.at).flatMap((message) => message.turns);
  });

/**
 * A message's text on average, from one real chat (22 messages, 4.2 KB), where tool calls and thinking count as messages
 * with none. Only the scan's rough estimate uses it.
 */
const MESSAGE_BYTES = 200;

const editorChats = (editor: string): ChatCopy[] => {
  const path = join(editor, 'globalStorage', 'state.vscdb');
  if (!existsSync(path)) {
    return [];
  }
  const copies = withDatabase(path, (db) => {
    if (!hasTable(db, 'cursorDiskKV')) {
      return [];
    }
    const { byId, subagents } = chatHeads(db);
    const found: ChatCopy[] = [];
    for (const { key, value } of rowsUnder(db, COMPOSER)) {
      if (isRecord(value)) {
        const id = key.slice(COMPOSER.length);
        const head = byId.get(id) ?? {};
        stringsOf(value.subagentComposerIds).forEach((child) => subagents.add(child));
        const messages =
          records(value.fullConversationHeadersOnly).length ||
          records(value.conversation).length ||
          Number(valueAt(value, 'headerLog', 'count') ?? 0);
        // A chat with no messages is a draft; one a cloud agent ran (`bc-`) keeps them on the maker's machine.
        if (messages > 0 && !id.startsWith('bc-')) {
          found.push({
            id,
            file: path,
            title: text(value.name) ?? text(head.name),
            cwd: folderIn(value) ?? folderIn(head),
            created: time(value.createdAt) ?? time(head.createdAt),
            updated: time(value.lastUpdatedAt) ?? time(head.lastUpdatedAt),
            textBytes: messages * MESSAGE_BYTES,
            read: () => readEditorChat(path, id)
          });
        }
      }
    }
    return found.filter((chat) => !subagents.has(chat.id));
  });
  if (copies.every((chat) => chat.cwd !== null)) {
    return copies;
  }
  const folders = workspaceFolders(editor);
  return copies.map((chat) => ({ ...chat, cwd: chat.cwd ?? folders.get(chat.id) ?? null }));
};

// ── Text copies ──────────────────────────────────────────────────────

const QUERY = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/g;

/**
 * Cursor's own context opens with a tag like `<user_info>`; markup the operator pastes never has the underscore.
 */
const CONTEXT = /^\s*<[a-z]+(_[a-z]+)+>/;

const typed = (message: string): string => {
  const queries = [...message.matchAll(QUERY)].map((match) => match[1] ?? '');
  if (queries.length) {
    return queries.join('\n\n').trim();
  }
  return CONTEXT.test(message) ? '' : message.trim();
};

/**
 * Cursor writes `[REDACTED]` over some of the model's words in these copies; the editor's database has them.
 */
const spoken = (message: string): string => message.replaceAll('[REDACTED]', '').trim();

const readTranscript = (path: string): TranscriptTurn[] =>
  readFileSync(path, 'utf-8')
    .split('\n')
    .flatMap((line): TranscriptTurn[] => {
      const record = parse(line);
      const role = valueAt(record, 'role');
      if (role !== 'user' && role !== 'assistant') {
        return [];
      }
      const content = valueAt(record, 'message', 'content');
      const message =
        typeof content === 'string'
          ? content
          : records(content)
              .flatMap((block) => (block.type === 'text' ? (text(block.text) ?? []) : []))
              .join('\n');
      const said = role === 'user' ? typed(message) : spoken(message);
      return said ? [{ role, text: said }] : [];
    });

const encoded = (name: string): string => name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * The folder a transcript directory is named after. The name flattens every separator to `-`, so it is matched against
 * the folders that exist, from the top down; one that's gone or renamed has no match.
 */
const folderNamed = (slug: string, dir: string): string | null =>
  entries(dir)
    .map((name) => ({ path: join(dir, name), name: encoded(name) }))
    .filter(({ name }) => name && (slug === name || slug.startsWith(`${name}-`)))
    .sort((first, second) => second.name.length - first.name.length)
    .reduce<string | null>(
      (found, { path, name }) => found ?? (slug === name ? path : folderNamed(slug.slice(name.length + 1), path)),
      null
    );

const slugFolder = (slug: string): string | null => {
  if (process.platform !== 'win32') {
    return folderNamed(slug, '/');
  }
  return /^[a-z]-/i.test(slug) ? folderNamed(slug.slice(2), `${slug.charAt(0)}:\\`) : null;
};

interface ChatMeta {
  title: string | null;
  cwd: string | null;
  created: number | null;
  updated: number | null;
  subagent: boolean;
}

const metaAt = (path: string | undefined): ChatMeta => {
  const meta = path === undefined ? null : readJson(path);
  return {
    title: text(valueAt(meta, 'title')),
    cwd: text(valueAt(meta, 'cwd')) ?? text(stringsOf(valueAt(meta, 'workspacePaths'))[0]),
    created: time(valueAt(meta, 'createdAtMs')),
    updated: time(valueAt(meta, 'updatedAtMs')),
    subagent: valueAt(meta, 'isSubagent') === true
  };
};

/**
 * The chats under a store's `projects/<slug>/agent-transcripts/`, as `<id>/<id>.jsonl` or, from older versions,
 * `<id>.jsonl`. A subagent's file sits deeper, in its chat's `subagents/`, and is never listed.
 */
const transcripts = (store: string, metaPath: (id: string) => string | undefined): ChatCopy[] =>
  entries(join(store, 'projects')).flatMap((slug) => {
    const project = join(store, 'projects', slug);
    const dir = join(project, 'agent-transcripts');
    const chats = entries(dir)
      .map((name) => (name.endsWith('.jsonl') ? join(dir, name) : join(dir, name, `${name}.jsonl`)))
      .filter((path) => existsSync(path))
      .map((file) => {
        const id = basename(file, '.jsonl');
        return { id, file, meta: metaAt(metaPath(id)) };
      });
    const folder = chats.some(({ meta }) => meta.cwd === null)
      ? (text(valueAt(readJson(join(project, '.workspace-trusted')), 'workspacePath')) ?? slugFolder(slug))
      : null;
    return chats
      .filter(({ meta }) => !meta.subagent)
      .map(({ id, file, meta }) => ({
        id,
        file,
        title: meta.title,
        cwd: meta.cwd ?? folder,
        created: meta.created,
        updated: meta.updated,
        textBytes: statSync(file).size,
        read: () => readTranscript(file)
      }));
  });

const cliMetas = (home: string): Map<string, string> =>
  new Map(
    entries(join(home, 'chats')).flatMap((folder) =>
      entries(join(home, 'chats', folder)).map((id) => [id, join(home, 'chats', folder, id, 'meta.json')] as const)
    )
  );

// ── Every store ──────────────────────────────────────────────────────

const first = <Value>(values: readonly (Value | null)[]): Value | null =>
  values.find((value) => value !== null) ?? null;

const known = (values: readonly (number | null)[]): number[] => values.filter((value) => value !== null);

const spokenBytes = (turns: readonly TranscriptTurn[]): number =>
  turns.reduce((total, turn) => total + bytesOf(turn.text), 0);

/**
 * The operator's messages in `copy` that `whole` doesn't have, each with the replies to it.
 */
const missingFrom = (whole: readonly TranscriptTurn[], copy: readonly TranscriptTurn[]): TranscriptTurn[] => {
  const asked = new Set(whole.filter((turn) => turn.role === 'user').map((turn) => oneLine(turn.text)));
  let missing = false;
  return copy.filter((turn) => {
    missing = turn.role === 'user' ? !asked.has(oneLine(turn.text)) : missing;
    return missing;
  });
};

/**
 * The copies' turns as one conversation. One copy can be cut short or redacted where another is whole, and a chat
 * carried on after the December switch has its later messages in only one of them, so the fullest copy leads and the
 * others add what it lacks.
 */
const joined = (copies: readonly TranscriptTurn[][]): TranscriptTurn[] =>
  copies
    .toSorted((first, second) => spokenBytes(second) - spokenBytes(first))
    .reduce((whole, copy) => [...whole, ...missingFrom(whole, copy)], []);

const merged = (id: string, copies: readonly [ChatCopy, ...ChatCopy[]]): CursorChat => {
  const updated = known(copies.map((copy) => copy.updated));
  const created = known(copies.map((copy) => copy.created));
  const modified = updated.length ? Math.max(...updated) : statSync(copies[0].file).mtimeMs;
  return {
    id,
    file: copies[0].file,
    title: first(copies.map((copy) => copy.title)),
    cwd: first(copies.map((copy) => copy.cwd)),
    created: created.length ? Math.min(...created) : modified,
    modified,
    textBytes: Math.max(...copies.map((copy) => copy.textBytes)),
    read: () => joined(copies.map((copy) => copy.read()))
  };
};

/**
 * Every chat Cursor or Grok Build kept on this computer, without reading any conversation.
 */
export const listCursorChats = (stores: CursorStores): CursorListing => {
  const unread: CursorListing['unread'] = [];
  const editor = (): ChatCopy[] => {
    try {
      return editorChats(stores.editor);
    } catch (err) {
      unread.push({
        path: join(stores.editor, 'globalStorage', 'state.vscdb'),
        reason: err instanceof Error ? err.message : String(err)
      });
      return [];
    }
  };
  const metas = cliMetas(stores.home);
  const copies = [
    ...editor(),
    ...transcripts(stores.home, (id) => metas.get(id)),
    ...stores.agentHosts.flatMap((host) => transcripts(host, (id) => join(host, 'sessions', id, 'meta.json')))
  ];
  const chats = [...Map.groupBy(copies, (copy) => copy.id)].flatMap(([id, [head, ...rest]]) =>
    head ? [merged(id, [head, ...rest])] : []
  );
  return { chats, unread };
};

export const cursorSession = (chat: CursorChat): HistorySession => ({
  host: 'cursor',
  id: chat.id,
  title: chat.title,
  cwd: chat.cwd,
  branch: null,
  lastActive: chat.modified,
  turns: chat.read()
});
