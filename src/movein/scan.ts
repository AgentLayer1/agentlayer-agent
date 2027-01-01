import { FOLDERS } from '@/config';
import { codexDataDir } from '@/hosts/adapters/codex/host';
import { listSessionFiles, type SessionFile, type SessionStores } from '@/hosts/sessions';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  cursorStores,
  listCursorChats,
  type CursorChat,
  type CursorListing,
  type CursorStores,
  type HistorySource
} from './cursor';
import { day } from './render';
import { cappedText, estimateTokens, TEXT_SHARE } from './tiers';

/**
 * A folder where local agents ran, with its worktrees and subfolders folded in.
 */
export interface HistoryFolder {
  folder: string;
  hosts: HistorySource[];
  sessions: number;
  first: string;
  last: string;
  /**
   * Raw transcript bytes, tool output included. Cursor's chats share one database, so theirs are a guess at their text.
   */
  bytes: number;
  /**
   * A rough token estimate for importing it, from its size and the tiers' ceiling; the import's dry run gives the exact
   * one.
   */
  estimatedTokens: number;
  git: boolean;
  exists: boolean;
  /**
   * Claude Code's own memory files for this folder.
   */
  memory: string[];
}

/**
 * A memory file a host keeps about the operator across every folder.
 */
export interface MemorySource {
  host: HistorySource;
  path: string;
  bytes: number;
}

export interface SkippedFolder {
  /**
   * Empty for the Cursor chats that name no folder.
   */
  folder: string;
  reason: 'agent home' | 'former agent home' | 'temporary folder' | 'no folder';
  sessions: number;
}

export interface HistoryScan {
  folders: HistoryFolder[];
  memory: MemorySource[];
  skipped: SkippedFolder[];
  /**
   * Stores that are there but couldn't be opened, so no count above includes them.
   */
  unread: CursorListing['unread'];
}

export interface ScanOptions {
  stores?: SessionStores;
  cursor?: CursorStores;
  /**
   * The operator's home folder: where the hosts' global memory files live, and the line no folder folds above.
   */
  userHome?: string;
  /**
   * The agent home being set up, left out like every other.
   */
  agentHome?: string;
  /**
   * Folders whose sessions are throwaway runs.
   */
  tempRoots?: readonly string[];
}

const ancestors = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...ancestors(dirname(dir))]);

/**
 * An agent home of any plugin carries `.state/version.json`; a folder at or beneath one is that agent's own work.
 */
export const agentHomeOf = (dir: string, agentHome?: string): string | null =>
  ancestors(dir).find(
    (candidate) => candidate === agentHome || existsSync(join(candidate, '.state', 'version.json'))
  ) ?? null;

const holdsHomes = (dir: string): boolean => {
  try {
    return readdirSync(dir).some((name) => existsSync(join(dir, name, '.state', 'version.json')));
  } catch {
    return false;
  }
};

/**
 * A home that was deleted or moved leaves no `.state` to find, but it lived where homes live: a folder that's gone, in
 * a folder that still holds agent homes, was one. Returns that former home's folder.
 */
export const formerHomeOf = (dir: string): string | null => {
  if (existsSync(dir)) {
    return null;
  }
  const chain = ancestors(dir);
  const surviving = chain.findIndex((candidate) => existsSync(candidate));
  const parent = chain[surviving];
  const gone = chain[surviving - 1];
  return parent !== undefined && gone !== undefined && holdsHomes(parent) ? gone : null;
};

export const TEMP_ROOTS: readonly string[] = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', tmpdir()];

const isTemporary = (dir: string, roots: readonly string[]): boolean =>
  roots.some((root) => dir === root || dir.startsWith(`${root}${sep}`));

/**
 * The main checkout a worktree's `.git` file points back to, from `gitdir: <main>/.git/worktrees/<name>`.
 */
const worktreeMain = (dotGit: string): string | null => {
  const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf-8'))?.[1]?.trim();
  if (gitdir === undefined) {
    return null;
  }
  const worktrees = dirname(resolve(dirname(dotGit), gitdir));
  return basename(worktrees) === 'worktrees' && basename(dirname(worktrees)) === '.git'
    ? dirname(dirname(worktrees))
    : null;
};

/**
 * The repository a folder belongs to, a worktree mapped to its main checkout, looking no higher than beneath the
 * operator's home folder; null outside a repository.
 */
export const repoRootOf = (dir: string, userHome: string): string | null => {
  const below = ancestors(dir).filter((candidate) => candidate.startsWith(`${userHome}${sep}`));
  const root = below.find((candidate) => existsSync(join(candidate, '.git')));
  if (root === undefined) {
    return null;
  }
  try {
    const dotGit = join(root, '.git');
    return statSync(dotGit).isFile() ? (worktreeMain(dotGit) ?? root) : root;
  } catch {
    return root;
  }
};

/**
 * A folder that's gone (a removed worktree) joins the repository it was named after: `acme-billing` or `acme/web`
 * beside or beneath `acme`.
 */
const foldGone = (folder: string, repos: readonly string[]): string =>
  repos.find((repo) => folder.startsWith(`${repo}-`) || folder.startsWith(`${repo}${sep}`)) ?? folder;

/**
 * The folder a session belongs to in the scan, shared with the import so both group sessions alike.
 */
export const folderKeys = (cwds: readonly string[], userHome: string): Map<string, string> => {
  const direct = new Map(cwds.map((cwd) => [cwd, repoRootOf(cwd, userHome) ?? cwd]));
  const repos = [...new Set(direct.values())].filter((key) => existsSync(join(key, '.git')));
  return new Map(
    [...direct].map(([cwd, key]) => [cwd, existsSync(key) || repos.includes(key) ? key : foldGone(key, repos)])
  );
};

/**
 * Why a session's folder is left out, and the folder to name for it; null when it's kept.
 */
export const excluded = (
  cwd: string,
  agentHome?: string,
  tempRoots: readonly string[] = TEMP_ROOTS
): { reason: SkippedFolder['reason']; folder: string } | null => {
  const home = agentHomeOf(cwd, agentHome);
  if (home !== null) {
    return { reason: 'agent home', folder: home };
  }
  if (isTemporary(cwd, tempRoots)) {
    return { reason: 'temporary folder', folder: cwd };
  }
  const former = formerHomeOf(cwd);
  return former === null ? null : { reason: 'former agent home', folder: former };
};

const markdownIn = (dir: string): string[] => {
  try {
    return readdirSync(dir)
      .filter((name) => /\.mdc?$/.test(name))
      .map((name) => join(dir, name))
      .sort();
  } catch {
    return [];
  }
};

const sizeOf = (path: string): number | null => {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
};

const globalMemory = (userHome: string, cursorHome: string): MemorySource[] =>
  (
    [
      ['claude', join(userHome, '.claude', 'CLAUDE.md')],
      ['codex', join(codexDataDir(), 'AGENTS.md')],
      ...markdownIn(join(cursorHome, 'rules')).map((path) => ['cursor', path] as const)
    ] as const
  ).flatMap(([host, path]) => {
    const bytes = sizeOf(path);
    return bytes ? [{ host, path, bytes }] : [];
  });

type HistoryFile = Omit<SessionFile, 'host'> & {
  host: HistorySource;
  /**
   * About how much of it is conversation text, which only its source knows.
   */
  textBytes: number;
  chat?: CursorChat;
};

const toFolder = (folder: string, files: readonly HistoryFile[], memory: string[]): HistoryFolder => {
  const sum = (pick: (file: HistoryFile) => number): number => files.reduce((total, file) => total + pick(file), 0);
  return {
    folder,
    hosts: [...new Set(files.map((file) => file.host))].sort(),
    sessions: files.length,
    first: day(Math.min(...files.map((file) => file.created || file.modified))),
    last: day(Math.max(...files.map((file) => file.modified))),
    bytes: sum((file) => file.bytes),
    estimatedTokens: estimateTokens(cappedText(sum((file) => file.textBytes))),
    git: existsSync(join(folder, '.git')),
    exists: existsSync(folder),
    memory
  };
};

/**
 * The scan, with each folder's Cursor chats still unread and the directories its sessions ran in, so an import takes them
 * from the folder the operator saw them in and lists Cursor's stores once.
 */
export const surveyHistory = ({
  stores,
  userHome = homedir(),
  cursor = cursorStores(userHome),
  agentHome = FOLDERS.HOME,
  tempRoots = TEMP_ROOTS
}: ScanOptions = {}): { scan: HistoryScan; chats: Map<string, CursorChat[]>; cwds: Map<string, string[]> } => {
  const { chats, unread } = listCursorChats(cursor);
  const homeless = chats.filter((chat) => chat.cwd === null).length;
  const files: HistoryFile[] = [
    ...listSessionFiles(stores).map((file) => ({ ...file, textBytes: file.bytes * TEXT_SHARE })),
    ...chats.flatMap((chat) => {
      const { file, cwd, textBytes, created, modified } = chat;
      return cwd === null
        ? []
        : [{ host: 'cursor' as const, file, cwd, bytes: textBytes, textBytes, created, modified, chat }];
    })
  ];
  const verdicts = new Map(
    [...new Set(files.map((file) => file.cwd))].map((cwd) => [cwd, excluded(cwd, agentHome, tempRoots)] as const)
  );
  const kept = files.filter((file) => !verdicts.get(file.cwd));
  const dropped = files.filter((file) => verdicts.get(file.cwd));
  const keys = folderKeys([...new Set(kept.map((file) => file.cwd))], userHome);
  const groups = Map.groupBy(kept, (file) => keys.get(file.cwd) ?? file.cwd);
  const memoryByFolder = Map.groupBy(
    kept
      .filter((file) => file.host === 'claude')
      .map((file) => ({ key: keys.get(file.cwd) ?? file.cwd, dir: join(dirname(file.file), 'memory') })),
    (entry) => entry.key
  );
  const folders = [...groups]
    .map(([folder, group]) =>
      toFolder(
        folder,
        group,
        [...new Set((memoryByFolder.get(folder) ?? []).map((entry) => entry.dir))].flatMap(markdownIn)
      )
    )
    .sort((first, second) => second.last.localeCompare(first.last) || second.sessions - first.sessions);
  const skipped = [
    ...Map.groupBy(dropped, (file) => {
      const verdict = verdicts.get(file.cwd);
      return verdict ? `${verdict.reason}\n${verdict.folder}` : '';
    })
  ].map(([key, group]) => {
    const [reason, folder] = key.split('\n') as [SkippedFolder['reason'], string];
    return { folder, reason, sessions: group.length };
  });
  return {
    scan: {
      folders,
      memory: globalMemory(userHome, cursor.home),
      skipped: homeless ? [...skipped, { folder: '', reason: 'no folder', sessions: homeless }] : skipped,
      unread
    },
    chats: new Map([...groups].map(([folder, group]) => [folder, group.flatMap((file) => file.chat ?? [])])),
    cwds: new Map([...groups].map(([folder, group]) => [folder, [...new Set(group.map((file) => file.cwd))]]))
  };
};

/**
 * Every folder where Claude Code, Codex, Antigravity or Cursor ran on this machine, newest first, from the transcripts'
 * names, sizes and opening records. Agent homes (any plugin's, this one included), temporary folders and chats with no
 * folder are left out and counted.
 */
export const scanHistory = (options?: ScanOptions): HistoryScan => surveyHistory(options).scan;
