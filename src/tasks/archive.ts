import { mkdirSync, renameSync } from '@/shared/home-files';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { scanAllTasks } from './scan';

const CLOSED: readonly string[] = ['done', 'cancelled'];

interface Archived {
  /** The ids moved. */
  readonly archived: string[];
  /** Closed tasks whose file name is already taken in the archive, left where they are for a person to look at. */
  readonly left: string[];
}

/** Moves every closed task into its project's `tasks/archive/`, which the active board never reads. */
export const archiveClosed = (): Archived =>
  scanAllTasks()
    .filter(({ frontmatter }) => CLOSED.includes(frontmatter.status))
    .reduce<Archived>(
      (moved, { filePath, frontmatter }) => {
        const target = join(dirname(filePath), 'archive', basename(filePath));
        if (existsSync(target)) {
          return { ...moved, left: [...moved.left, frontmatter.id] };
        }
        mkdirSync(dirname(target), { recursive: true });
        renameSync(filePath, target);
        return { ...moved, archived: [...moved.archived, frontmatter.id] };
      },
      { archived: [], left: [] }
    );
