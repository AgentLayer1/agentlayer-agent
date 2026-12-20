import { FOLDERS } from '@/config';
import { codexDataDir } from '@/hosts/adapters/codex/host';
import type { HostName } from '@/hosts/contract';
import { listSessionFiles, type SessionFile, type SessionStores } from '@/hosts/sessions';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { estimateTokens, roughTextBytes } from './tiers';

/**
 * A folder where local agents ran, with its worktrees and subfolders folded in.
 */
export interface HistoryFolder {
  folder: string;
  hosts: HostName[];
  sessions: number;
  first: string;
  last: string;
  /**
   * Raw transcript bytes, tool output included.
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
  host: HostName;
  path: string;
  bytes: number;
}

export interface SkippedFolder {
  folder: string;
  reason: 'agent home' | 'former agent home' | 'temporary folder';
  sessions: number;
}

export interface HistoryScan {
  folders: HistoryFolder[];
  memory: MemorySource[];
  skipped: SkippedFolder[];
}

export interface ScanOptions {
  stores?: SessionStores;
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

const day = (epoch: number): string => new Date(epoch).toISOString().slice(0, 10);

const markdownIn = (dir: string): string[] => {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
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

const globalMemory = (userHome: string): MemorySource[] =>
  (
    [
      ['claude', join(userHome, '.claude', 'CLAUDE.md')],
      ['codex', join(codexDataDir(), 'AGENTS.md')]
    ] as const
  ).flatMap(([host, path]) => {
    const bytes = sizeOf(path);
    return bytes ? [{ host, path, bytes }] : [];
  });

const toFolder = (folder: string, files: readonly SessionFile[], memory: string[]): HistoryFolder => {
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  return {
    folder,
    hosts: [...new Set(files.map((file) => file.host))].sort(),
    sessions: files.length,
    first: day(Math.min(...files.map((file) => file.created || file.modified))),
    last: day(Math.max(...files.map((file) => file.modified))),
    bytes,
    estimatedTokens: estimateTokens(roughTextBytes(bytes)),
    git: existsSync(join(folder, '.git')),
    exists: existsSync(folder),
    memory
  };
};

/**
 * Every folder where Claude Code, Codex or Antigravity ran on this machine, newest first, from the transcripts' names,
 * sizes and opening records. Agent homes (any plugin's, this one included) and temporary folders are left out and
 * counted.
 */
export const scanHistory = ({
  stores,
  userHome = homedir(),
  agentHome = FOLDERS.HOME,
  tempRoots = TEMP_ROOTS
}: ScanOptions = {}): HistoryScan => {
  const files = listSessionFiles(stores);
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
  return { folders, memory: globalMemory(userHome), skipped };
};
