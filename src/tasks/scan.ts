import { FOLDERS } from '@/config';
import { createLogger } from '@/shared/log';
import { TASK_FILE } from '@/tasks/prefix';
import type { TaskFile } from '@/tasks/types';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { assignPrefixes, derivePrefix } from './prefix';
import { parseTaskFile } from './schema';

/** A project folder's name: checked before it becomes a path, so `../x` never reaches the filesystem. */
export const PROJECT_SLUG = /^[a-z0-9][a-z0-9_-]*$/i;

/** Whether `project` is a plain slug with a folder under projects/. */
export const isProject = (project: string): boolean => PROJECT_SLUG.test(project) && existsSync(join(FOLDERS.PROJECTS, project));

const log = createLogger('tasks.scan');

// ── Project discovery ────────────────────────────────────────────────

/** List every project (directory under FOLDERS.PROJECTS that contains a `tasks/` folder). */
export const discoverProjects = (): string[] => {
  if (!existsSync(FOLDERS.PROJECTS)) return [];
  return readdirSync(FOLDERS.PROJECTS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(FOLDERS.PROJECTS, e.name, 'tasks')))
    .map((e) => e.name)
    .sort();
};

/** The most-used prefix among the task files directly in `dir`, or null when it has none. */
const commonPrefix = (dir: string): string | null => {
  if (!existsSync(dir)) return null;
  const counts = new Map<string, number>();
  for (const f of readdirSync(dir).filter(isTaskFile)) {
    const prefix = f.match(TASK_FILE)?.[1];
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
};

/**
 * Build the prefix → project map by walking the filesystem. A project keeps the prefix its task files use, whatever its
 * name would derive (a directory named `homestead` may have always used `hd`, not `ho`), and the archived files' when
 * none are in place. Pure assignment logic (precedence, collision suffixing) lives in `assignPrefixes`.
 */
export const buildPrefixMap = (projects: readonly string[] = discoverProjects()): Map<string, string> => {
  const found = projects.map((project) => {
    const dir = join(FOLDERS.PROJECTS, project, 'tasks');
    return { project, live: commonPrefix(dir), archived: commonPrefix(join(dir, 'archive')) };
  });
  // Tasks in place claim their prefix first: an id must never resolve away from one to a project that only archived its own.
  const { true: working = [], false: resting = [] } = Object.groupBy(found, ({ live }) => `${live !== null}`);
  return assignPrefixes(
    [...working, ...resting].map(({ project, live, archived }) => ({ project, inferred: live ?? archived })),
    (prefix, project) =>
      log.warn(
        `Two projects resolve to task prefix "${prefix}" from existing task files; "${project}" was suffixed. Rename its task files to resolve the conflict.`
      )
  );
};

/** Resolve a project's effective task-id prefix — the collision-resolved value
 *  from `buildPrefixMap`, so IDs minted by `getNextId` match what `findTaskById`
 *  later resolves. A project with no `tasks/` folder yet is counted in, as its first task will make it. */
export const getProjectPrefix = (project: string): string => {
  const projects = [...new Set([...discoverProjects(), project])].sort();
  return [...buildPrefixMap(projects)].find(([, slug]) => slug === project)?.[0] ?? derivePrefix(project);
};

// ── Task scanning ────────────────────────────────────────────────────

/** Task files are `<prefix>-<NNN>...md`; skips README.md and other non-task
 *  markdown (archive/ dirs carry a README) so they don't log parse warnings. */
const isTaskFile = (name: string): boolean => name.endsWith('.md') && !name.startsWith('.') && TASK_FILE.test(name);

interface DirRead {
  tasks: TaskFile[];
  /** Absolute paths of the task files that didn't parse. */
  malformed: string[];
}

/** Parse every task markdown file directly inside `dir` (non-recursive — the
 *  `archive/` subdir is skipped here because it isn't a `.md` file). */
const readTaskFiles = (dir: string): DirRead => {
  const paths = existsSync(dir)
    ? readdirSync(dir)
        .filter(isTaskFile)
        .map((file) => join(dir, file))
    : [];
  const parsed = paths.map((filePath) => ({ filePath, task: parseTaskFile(filePath) }));
  const malformed = parsed.flatMap(({ filePath, task }) => (task ? [] : [filePath]));
  malformed.forEach((filePath) => log.warn(`Failed to parse task file: ${filePath}`));
  return { tasks: parsed.flatMap(({ task }) => (task ? [task] : [])), malformed };
};

const readTaskDir = (dir: string): TaskFile[] => readTaskFiles(dir).tasks;

/** Scan a single project's tasks/ folder (active tasks; excludes archive/). */
const scanProject = (project: string): TaskFile[] => readTaskDir(join(FOLDERS.PROJECTS, project, 'tasks'));

/** Scan all discovered projects for active task files. */
export const scanAllTasks = (): TaskFile[] => discoverProjects().flatMap(scanProject);

/** Scan a single project's tasks/archive/ folder (closed: done/cancelled). */
const scanProjectArchive = (project: string): TaskFile[] =>
  readTaskDir(join(FOLDERS.PROJECTS, project, 'tasks', 'archive'));

/** Scan all discovered projects for archived (closed) task files. Dependency
 *  resolution needs these: a `done` dep is moved to tasks/archive/, and if it's
 *  absent from the status map its dependents read it as unresolved and get
 *  falsely auto-blocked. Not part of the active working set — status only. */
export const scanArchivedTasks = (): TaskFile[] => discoverProjects().flatMap(scanProjectArchive);

export interface TaskScan {
  tasks: TaskFile[];
  archived: TaskFile[];
  /**
   * Task files on disk that can't be parsed: malformed frontmatter (a stray indent before `---`, a truncated
   * block) drops them from every scan, and without this list they'd read as deleted rather than broken.
   */
  malformed: string[];
}

/** One pass over every project's `tasks/` and `tasks/archive/` folders. */
export const scanTasks = (): TaskScan => {
  const reads = discoverProjects().map((project) => ({
    live: readTaskFiles(join(FOLDERS.PROJECTS, project, 'tasks')),
    archive: readTaskFiles(join(FOLDERS.PROJECTS, project, 'tasks', 'archive'))
  }));
  return {
    tasks: reads.flatMap(({ live }) => live.tasks),
    archived: reads.flatMap(({ archive }) => archive.tasks),
    malformed: reads.flatMap(({ live, archive }) => [...live.malformed, ...archive.malformed])
  };
};

/** Get the next available task ID for a project. Scans both active and archive dirs. */
export const getNextId = (project: string): string => {
  const prefix = getProjectPrefix(project);
  const tasksDir = join(FOLDERS.PROJECTS, project, 'tasks');
  const idRe = new RegExp(`^${prefix}-(\\d+)`);
  let maxNum = 0;

  const scanDir = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.md')) continue;
      const m = file.match(idRe);
      if (m) {
        const num = parseInt(m[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
  };

  scanDir(tasksDir);
  scanDir(join(tasksDir, 'archive'));

  const next = maxNum + 1;
  return `${prefix}-${next < 1000 ? String(next).padStart(3, '0') : String(next)}`;
};

/**
 * Find a task by its ID across all projects. Returns null if no project's
 * prefix matches or no file matches.
 *
 * Fast path: filenames are `<id>-<slug>.md` by convention (or bare `<id>.md`),
 * so we match by filename and parse only that one file.
 */
export const findTaskById = (id: string): TaskFile | null => {
  const dashIdx = id.indexOf('-');
  if (dashIdx === -1) return null;

  const project = buildPrefixMap().get(id.slice(0, dashIdx));
  if (!project) return null;

  const tasksDir = join(FOLDERS.PROJECTS, project, 'tasks');
  if (!existsSync(tasksDir)) return null;

  const match = readdirSync(tasksDir).find(
    (f) => (f.startsWith(`${id}-`) || f === `${id}.md`) && f.endsWith('.md') && !f.startsWith('.')
  );
  return match ? parseTaskFile(join(tasksDir, match)) : null;
};

/** Query tasks with optional filters. Sorted by priority, then due date, then created. */
export const queryTasks = (filters: {
  assignee?: string;
  status?: string;
  project?: string;
  priority?: string;
}): TaskFile[] => {
  const priorityOrder: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

  return scanAllTasks()
    .filter((t) => !filters.assignee || t.frontmatter.assignee.includes(filters.assignee))
    .filter((t) => !filters.status || t.frontmatter.status === filters.status)
    .filter((t) => !filters.project || t.frontmatter.project === filters.project)
    .filter((t) => !filters.priority || t.frontmatter.priority === filters.priority)
    .sort((a, b) => {
      const pDiff = (priorityOrder[a.frontmatter.priority] ?? 9) - (priorityOrder[b.frontmatter.priority] ?? 9);
      if (pDiff !== 0) return pDiff;
      const aDue = a.frontmatter.due || '9999';
      const bDue = b.frontmatter.due || '9999';
      if (aDue !== bDue) return aDue.localeCompare(bDue);
      return a.frontmatter.created.localeCompare(b.frontmatter.created);
    });
};
