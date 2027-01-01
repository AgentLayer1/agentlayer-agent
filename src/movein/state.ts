import { FOLDERS } from '@/config';
import { mkdirSync, renameSync, writeFileSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Folders and memory files picked at setup, waiting for the first session to absorb them.
 */
export interface PendingMove {
  folders: string[];
  memory: string[];
  saved: string;
}

/**
 * What a move picked and what it already brought in, so the next import reads only newer sessions.
 */
export interface MoveInState {
  pending: PendingMove | null;
  /**
   * Per folder, the last activity (epoch ms) of the newest session imported. Cursor's is its own, so a folder
   * imported from the hosts first still brings its older Cursor chats. `worktrees` says the import looked in the
   * repository's worktrees kept elsewhere too; one without it never did, so their older sessions are still to bring.
   */
  imported: Record<string, { through: number; cursor?: number; worktrees?: boolean; at: string }>;
  /**
   * Per memory file, its modification time (epoch ms) when it was last copied.
   */
  memory: Record<string, { modified: number; at: string }>;
}

export const stateFile = (): string => join(FOLDERS.DATA, 'move-in.json');

const EMPTY: MoveInState = { pending: null, imported: {}, memory: {} };

export const readMoveIn = (): MoveInState => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(stateFile(), 'utf-8'));
    return isRecord(parsed) ? { ...EMPTY, ...(parsed as Partial<MoveInState>) } : EMPTY;
  } catch {
    return EMPTY;
  }
};

export const writeMoveIn = (state: MoveInState): void => {
  const path = stateFile();
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temp, path);
};
