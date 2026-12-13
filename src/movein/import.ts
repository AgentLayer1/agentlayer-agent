import { FOLDERS } from '@/config';
import type { HostName } from '@/hosts/contract';
import { scanSessions, type HostSession, type SessionStores } from '@/hosts/sessions';
import { redactSecrets } from '@/knowledge/utils';
import { slugify } from '@/tasks/mutate';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { bytesOf, day, renderSession, summaryForm, tierSessions, type RenderedSession } from './render';
import { excluded, folderKeys, scanHistory, TEMP_ROOTS, type HistoryFolder } from './scan';
import { readMoveIn, writeMoveIn, type MoveInState, type PendingMove } from './state';
import { estimateTokens, LARGE_TOKENS } from './tiers';

export const IMPORT_MODES = ['save', 'estimate', 'run'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export interface ImportRequest {
  folders: readonly string[];
  memory: readonly string[];
  mode: ImportMode;
  now?: Date;
  stores?: SessionStores;
  userHome?: string;
  tempRoots?: readonly string[];
}

export interface FolderPlan {
  folder: string;
  slug: string;
  sessions: { full: number; summary: number; messages: number; dropped: number; alreadyImported: number };
  bytes: { full: number; summary: number; messages: number; memory: number };
  estimatedTokens: number;
}

export interface ImportOutcome {
  mode: ImportMode;
  folders: FolderPlan[];
  memory: { path: string; bytes: number }[];
  estimatedTokens: number;
  /**
   * Over the line where the first move takes a large share of a plan's usage.
   */
  large: boolean;
  written: string[];
  /**
   * Summary inputs left for the skill: read `input`, write the summary to `output`.
   */
  summarize: { folder: string; input: string; output: string }[];
  pending: PendingMove | null;
}

const slugsFor = (folders: readonly string[]): Map<string, string> => {
  const plain = folders.map((folder) => slugify(basename(folder)) || 'folder');
  return new Map(
    folders.map((folder, index) => {
      const slug = plain[index] ?? 'folder';
      const clash = plain.filter((other) => other === slug).length > 1;
      return [folder, clash ? slugify(`${basename(dirname(folder))}-${basename(folder)}`) : slug];
    })
  );
};

const unusedPath = (path: string, attempt = 1): string => {
  const candidate = attempt === 1 ? path : path.replace(/\.md$/, `-${attempt}.md`);
  return existsSync(candidate) ? unusedPath(path, attempt + 1) : candidate;
};

const yamlList = (items: readonly string[]): string => `[${items.join(', ')}]`;

interface NoteMeta {
  title: string;
  folder: string;
  hosts: readonly HostName[];
  sessions: readonly RenderedSession[];
  depth: string;
  imported: string;
}

const frontmatter = ({ title, folder, hosts, sessions, depth, imported }: NoteMeta): string => {
  const days = sessions.map((session) => day(session.lastActive)).sort();
  return [
    '---',
    `title: ${JSON.stringify(title)}`,
    'type: history',
    `folder: ${JSON.stringify(folder)}`,
    `hosts: ${yamlList(hosts)}`,
    `sessions: ${sessions.length}`,
    `covers: ${days[0] ?? imported} to ${days.at(-1) ?? imported}`,
    `depth: ${depth}`,
    `imported: ${imported}`,
    '---',
    ''
  ].join('\n');
};

const READER_NOTE =
  '**You** is the operator, in their own words: read it for who they are, what they work on, how they like things done, and what they corrected. **Agent** is the coding agent that worked with them.';

const note = (meta: NoteMeta, lead: string, render: (session: RenderedSession) => string): string =>
  redactSecrets(
    [
      frontmatter(meta),
      `# ${meta.title}`,
      '',
      `${lead} ${READER_NOTE}`,
      '',
      ...meta.sessions.map(render).flatMap((block) => [block, ''])
    ].join('\n')
  );

const memoryNote = (title: string, sources: readonly { path: string; text: string }[], imported: string): string =>
  redactSecrets(
    [
      '---',
      `title: ${JSON.stringify(title)}`,
      'type: history',
      'depth: memory',
      `imported: ${imported}`,
      '---',
      '',
      `# ${title}`,
      '',
      "What the operator's coding agent kept in its own memory about them and their work, copied word for word.",
      '',
      ...sources.flatMap(({ path, text }) => [`## ${path}`, '', text.trim(), ''])
    ].join('\n')
  );

const changedSince = (path: string, state: MoveInState): { path: string; bytes: number; modified: number }[] => {
  try {
    const stats = statSync(path);
    const seen = state.memory[path]?.modified;
    return seen !== undefined && seen >= stats.mtimeMs ? [] : [{ path, bytes: stats.size, modified: stats.mtimeMs }];
  } catch {
    return [];
  }
};

interface Planned {
  plan: FolderPlan;
  row: HistoryFolder;
  hosts: HostName[];
  tiers: ReturnType<typeof tierSessions>;
  memoryFiles: { path: string; bytes: number; modified: number }[];
  through: number;
}

const planFolder = (
  row: HistoryFolder,
  slug: string,
  sessions: readonly HostSession[],
  state: MoveInState,
  now: number
): Planned => {
  const since = state.imported[row.folder]?.through ?? 0;
  const fresh = sessions.filter((session) => session.lastActive > since);
  const tiers = tierSessions(fresh.map(renderSession), now);
  const sum = (items: readonly RenderedSession[], pick: (item: RenderedSession) => string) =>
    items.reduce((total, item) => total + bytesOf(pick(item)), 0);
  const memoryFiles = row.memory.flatMap((path) => changedSince(path, state));
  const bytes = {
    full: sum(tiers.full, (item) => item.full),
    summary: sum(tiers.summary, (item) => summaryForm(item, now)),
    messages: sum(tiers.messages, (item) => item.messages),
    memory: memoryFiles.reduce((total, file) => total + file.bytes, 0)
  };
  return {
    plan: {
      folder: row.folder,
      slug,
      sessions: {
        full: tiers.full.length,
        summary: tiers.summary.length,
        messages: tiers.messages.length,
        dropped: tiers.dropped.length,
        alreadyImported: sessions.length - fresh.length
      },
      bytes,
      estimatedTokens: estimateTokens(bytes.full + bytes.summary + bytes.messages + bytes.memory)
    },
    row,
    hosts: [...new Set(fresh.map((session) => session.host))].sort(),
    tiers,
    memoryFiles,
    through: Math.max(since, ...sessions.map((session) => session.lastActive))
  };
};

const write = (path: string, body: string): string => {
  mkdirSync(dirname(path), { recursive: true });
  const target = unusedPath(path);
  writeFileSync(target, body);
  return target;
};

const writeWhen = (any: boolean, path: string, body: () => string): string[] => (any ? [write(path, body())] : []);

const writeFolder = (
  planned: Planned,
  imported: string,
  now: number
): { written: string[]; summarize: ImportOutcome['summarize'] } => {
  const { plan, tiers, hosts, memoryFiles } = planned;
  const inbox = join(FOLDERS.INBOX_RAW, 'history', plan.slug);
  const meta = (depth: string, sessions: readonly RenderedSession[], label: string): NoteMeta => ({
    title: `History: ${basename(plan.folder)}, ${label}`,
    folder: plan.folder,
    hosts,
    sessions,
    depth,
    imported
  });
  const written = [
    ...writeWhen(tiers.full.length > 0, join(inbox, `full-${imported}.md`), () =>
      note(
        meta('full', tiers.full, 'recent sessions in full'),
        `The coding agents' sessions in \`${plan.folder}\`, newest first, every turn.`,
        (session) => session.full
      )
    ),
    ...writeWhen(tiers.messages.length > 0, join(inbox, `messages-${imported}.md`), () =>
      note(
        meta('messages', tiers.messages, 'older sessions, your messages'),
        `Older sessions in \`${plan.folder}\`, newest first: every message the operator typed, and how each session ended.`,
        (session) => session.messages
      )
    ),
    ...writeWhen(memoryFiles.length > 0, join(inbox, `memory-${imported}.md`), () =>
      memoryNote(
        `History: ${basename(plan.folder)}, the agent's memory`,
        memoryFiles.map(({ path }) => ({ path, text: readFileSync(path, 'utf-8') })),
        imported
      )
    )
  ];
  const summarize = tiers.summary.length
    ? [
        {
          folder: plan.folder,
          input: write(
            join(FOLDERS.DATA, 'move-in', plan.slug, `summary-input-${imported}.md`),
            note(
              meta('summary-input', tiers.summary, 'sessions to summarize'),
              `Sessions in \`${plan.folder}\` to summarize, newest first: every turn of those under six months old, and the operator's messages and each outcome for older ones.`,
              (session) => summaryForm(session, now)
            )
          ),
          output: unusedPath(join(inbox, `summary-${imported}.md`))
        }
      ]
    : [];
  return { written, summarize };
};

const withoutImported = (
  pending: PendingMove | null,
  folders: readonly string[],
  memory: readonly string[]
): PendingMove | null => {
  if (pending === null) {
    return null;
  }
  const left = {
    ...pending,
    folders: pending.folders.filter((folder) => !folders.includes(folder)),
    memory: pending.memory.filter((path) => !memory.includes(path))
  };
  return left.folders.length || left.memory.length ? left : null;
};

/**
 * Brings the picked folders' local agent history and the picked memory files into the inbox, in tiers by age and
 * size. `save` records the picks for later, `estimate` reports sizes and tokens without writing, `run` writes the notes
 * and the summary inputs and moves the folders' watermarks, so a second run only adds newer sessions.
 */
export const importHistory = ({
  folders,
  memory,
  mode,
  now = new Date(),
  stores,
  userHome = homedir(),
  tempRoots = TEMP_ROOTS
}: ImportRequest): ImportOutcome => {
  const scan = scanHistory({ stores, userHome, tempRoots });
  const rows = new Map(scan.folders.map((row) => [row.folder, row]));
  const globals = new Map(scan.memory.map((source) => [source.path, source]));
  const unknown = [...folders.filter((folder) => !rows.has(folder)), ...memory.filter((path) => !globals.has(path))];
  if (unknown.length) {
    throw new Error(
      `Not in the history scan, so not imported: ${unknown.join(', ')}. Run history_scan and pick from it.`
    );
  }
  const state = readMoveIn();
  const today = day(now.getTime());
  const picked = folders.flatMap((folder) => {
    const row = rows.get(folder);
    return row ? [row] : [];
  });
  const pickedMemory = memory.flatMap((path) => {
    const source = globals.get(path);
    return source ? changedSince(source.path, state).map((file) => ({ ...file, host: source.host })) : [];
  });

  if (mode === 'save') {
    const pending =
      folders.length || memory.length ? { folders: [...folders], memory: [...memory], saved: today } : null;
    writeMoveIn({ ...state, pending });
    const tokens = picked.reduce((sum, row) => sum + row.estimatedTokens, 0);
    return {
      mode,
      folders: [],
      memory: [],
      estimatedTokens: tokens,
      large: tokens > LARGE_TOKENS,
      written: [],
      summarize: [],
      pending
    };
  }

  const { sessions } = scanSessions({ since: 0, scopes: picked.map((row) => row.folder), stores });
  const keys = folderKeys([...new Set(sessions.flatMap((session) => (session.cwd ? [session.cwd] : [])))], userHome);
  const byFolder = Map.groupBy(
    sessions.filter((session) => session.cwd !== null && excluded(session.cwd, FOLDERS.HOME, tempRoots) === null),
    (session) => (session.cwd ? (keys.get(session.cwd) ?? session.cwd) : '')
  );
  const slugs = slugsFor(picked.map((row) => row.folder));
  const plans = picked.map((row) =>
    planFolder(row, slugs.get(row.folder) ?? 'folder', byFolder.get(row.folder) ?? [], state, now.getTime())
  );
  const memoryBytes = pickedMemory.reduce((sum, file) => sum + file.bytes, 0);
  const estimatedTokens =
    plans.reduce((sum, planned) => sum + planned.plan.estimatedTokens, 0) + estimateTokens(memoryBytes);
  const outcome = {
    mode,
    folders: plans.map((planned) => planned.plan),
    memory: pickedMemory.map(({ path, bytes }) => ({ path, bytes })),
    estimatedTokens,
    large: estimatedTokens > LARGE_TOKENS
  };
  if (mode === 'estimate') {
    return { ...outcome, written: [], summarize: [], pending: state.pending };
  }

  const results = plans.map((planned) => writeFolder(planned, today, now.getTime()));
  const globalNotes = [...Map.groupBy(pickedMemory, (file) => file.host)].map(([host, files]) =>
    write(
      join(FOLDERS.INBOX_RAW, 'history', 'memory', `${host}-${today}.md`),
      memoryNote(
        `History: ${host}'s memory of you`,
        files.map(({ path }) => ({ path, text: readFileSync(path, 'utf-8') })),
        today
      )
    )
  );
  const copied = [...plans.flatMap((planned) => planned.memoryFiles), ...pickedMemory];
  const pending = withoutImported(state.pending, folders, memory);
  writeMoveIn({
    pending,
    imported: {
      ...state.imported,
      ...Object.fromEntries(plans.map((planned) => [planned.row.folder, { through: planned.through, at: today }]))
    },
    memory: {
      ...state.memory,
      ...Object.fromEntries(copied.map((file) => [file.path, { modified: file.modified, at: today }]))
    }
  });
  return {
    ...outcome,
    written: [...results.flatMap((result) => result.written), ...globalNotes],
    summarize: results.flatMap((result) => result.summarize),
    pending
  };
};
