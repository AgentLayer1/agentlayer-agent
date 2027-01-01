import { AGENT_SLUG, FOLDERS, TIMEZONE } from '@/config';
import { createLogger } from '@/shared/log';
import {
  PostWriteDriftError,
  type CreateTaskOptions,
  type TaskFile,
  type TaskFrontmatter,
  type TaskStatus,
  type ThreadEntry,
  type UpdateTaskOptions
} from '@/tasks/types';
import { todayDate } from '@/shared/date';
import { readText, slugify } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { join } from 'path';
import { writeDashboardSafe } from './dashboard';
import { normalizeHorizon } from './horizon';
import { issueLabel } from './issue';
import { buildTaskMap, rewriteLinks } from './link';
import { findTaskById, getNextId, isProject } from './scan';
import {
  defaultFrontmatter,
  isSectionHeader,
  isValidTransition,
  parseFrontmatter,
  parseTaskFile,
  replaceDescription,
  replaceFrontmatter,
  serializeTask
} from './schema';

const log = createLogger('tasks.mutate');

const now = () => {
  // 'sv' locale gives ISO-like "YYYY-MM-DD HH:MM:SS"
  const [date, time] = new Date().toLocaleString('sv', { timeZone: TIMEZONE }).split(' ');
  return `${date} ${time.slice(0, 5)}`;
};

const isFieldEqual = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) {
    // Set-equality — YAML re-emit can shuffle but never duplicate. `[a,b]` and
    // `[b,a,a]` must compare unequal (the prior `every+includes` was symmetric
    // only for unique inputs).
    if (a.length !== b.length) return false;
    const setA = new Set(a);
    return setA.size === a.length && b.every((v) => setA.has(v));
  }
  return a === b;
};

const updateTaskOnDisk = (
  filePath: string,
  apply: (fm: TaskFrontmatter) => void,
  editBody = (content: string) => content
): TaskFrontmatter => {
  const content = editBody(readText(filePath));
  const fm = parseFrontmatter(content);
  if (!fm) throw new Error(`Failed to parse frontmatter: ${filePath}`);

  apply(fm);
  fm.updated = todayDate();

  writeFileAtomic(filePath, replaceFrontmatter(content, fm));
  return fm;
};

/**
 * Append a thread entry to the end of a task file.
 * Only touches the frontmatter (updated date) and appends raw text.
 * Body content is never parsed or modified.
 */
const appendThreadToDisk = (filePath: string, type: ThreadEntry['type'], author: string, message: string): void => {
  let content = readText(filePath);
  const fm = parseFrontmatter(content);
  if (!fm) throw new Error(`Failed to parse frontmatter: ${filePath}`);

  fm.updated = todayDate();
  content = replaceFrontmatter(content, fm);

  // Format and append the callout block
  const lines = [`> [!${type}] ${author.replace(/\s+/g, ' ').trim()} · ${now()}`];
  for (const msgLine of message.split('\n')) {
    lines.push(`> ${msgLine}`);
  }
  content = content.trimEnd() + '\n\n' + lines.join('\n') + '\n';

  writeFileAtomic(filePath, content);
};

/**
 * Asserts that every requested field is reflected in the observed frontmatter.
 * Throws `PostWriteDriftError` on the first mismatch — write happened but the
 * value didn't land. Arrays compare as sets (order-independent) since YAML
 * re-emit can legitimately reshuffle them. Fields explicitly set to `undefined`
 * are skipped.
 */
export const verifyMutation = (
  taskId: string,
  filePath: string,
  requested: Partial<TaskFrontmatter>,
  observed: TaskFrontmatter
): void => {
  for (const [field, expected] of Object.entries(requested)) {
    if (expected === undefined) continue;
    const actual = observed[field as keyof TaskFrontmatter];
    if (!isFieldEqual(actual, expected)) {
      throw new PostWriteDriftError(taskId, field, expected, actual, filePath);
    }
  }
};

// ── Create ────────────────────────────────────────────────────────────
// New files are fully serialized — no round-trip risk.

/** A section heading inside a description would end the Description section early and swallow what follows. */
const assertDescription = (description: string | undefined): void => {
  if (description?.split('\n').some(isSectionHeader)) {
    throw new Error('A description cannot contain a ## Description, ## Checklist or ## Thread heading');
  }
};

export const createTask = (opts: CreateTaskOptions): TaskFile => {
  if (!isProject(opts.project))
    throw new Error(`Unknown project: ${opts.project} (directory not found under ${FOLDERS.PROJECTS})`);
  assertDescription(opts.description);

  const id = getNextId(opts.project);
  const slug = slugify(opts.title);
  const fileName = `${id}-${slug}.md`;
  const filePath = join(FOLDERS.PROJECTS, opts.project, 'tasks', fileName);

  const fm: TaskFrontmatter = {
    ...defaultFrontmatter(opts.project, opts.title, opts.assignee ?? [AGENT_SLUG]),
    id,
    ...(opts.priority && { priority: opts.priority }),
    ...(opts.type && { type: opts.type }),
    ...(opts.labels && { labels: opts.labels }),
    ...(opts.due && { due: opts.due }),
    ...(opts.horizon && { horizon: normalizeHorizon(opts.horizon) }),
    ...(opts.depends_on && { depends_on: opts.depends_on }),
    ...(opts.blocked_by && { blocked_by: opts.blocked_by }),
    ...(opts.parent && { parent: opts.parent })
  };

  const task: TaskFile = {
    frontmatter: fm,
    description: opts.description ?? '',
    checklist: (opts.checklist ?? []).map((text) => ({ checked: false, text })),
    thread: [],
    filePath
  };

  writeFileAtomic(filePath, serializeTask(task));
  log.info(`Created task ${id}: ${opts.title} in ${opts.project}`);
  writeDashboardSafe();
  return task;
};

// ── Update ────────────────────────────────────────────────────────────
// Surgical: frontmatter plus, when given, the Description section; checklist and thread are untouched.

export const updateTask = (id: string, { description, ...requested }: UpdateTaskOptions): void => {
  const task = findTaskById(id);
  if (!task) throw new Error(`Task not found: ${id}`);
  if (requested.issue && !issueLabel(requested.issue)) {
    throw new Error(
      `Not a GitHub issue URL: ${requested.issue} (expected https://github.com/<owner>/<repo>/issues/<number>)`
    );
  }
  const fields =
    requested.horizon === undefined ? requested : { ...requested, horizon: normalizeHorizon(requested.horizon) };

  // Validate status transitions
  if (fields.status && fields.status !== task.frontmatter.status) {
    if (!isValidTransition(task.frontmatter.status, fields.status as TaskStatus)) {
      throw new Error(`Invalid status transition: ${task.frontmatter.status} -> ${fields.status}`);
    }
  }
  assertDescription(description);

  updateTaskOnDisk(
    task.filePath,
    (fm) => {
      Object.assign(fm, fields);
      if ((fields.status === 'done' || fields.status === 'cancelled') && fields.status !== task.frontmatter.status) {
        fm.closed = todayDate();
      }
    },
    (content) => (description === undefined ? content : replaceDescription(content, description))
  );

  // Round-trip: re-read fresh from disk and assert every requested field
  // actually persisted. The frontmatter returned by updateTaskOnDisk
  // is the in-memory value; only a fresh read catches serialization drift,
  // partial writes, or sandbox rejection.
  const observed = parseTaskFile(task.filePath);
  if (!observed) {
    throw new Error(`Failed to re-read frontmatter after write: ${task.filePath}`);
  }
  verifyMutation(id, task.filePath, fields, observed.frontmatter);
  if (description !== undefined && observed.description !== description.trim()) {
    throw new PostWriteDriftError(id, 'description', description.trim(), observed.description, task.filePath);
  }

  log.info(`Updated task ${id}: ${JSON.stringify(fields)}${description === undefined ? '' : ' + description'}`);
  writeDashboardSafe();
};

// ── Close ─────────────────────────────────────────────────────────────
// Schema disallows open -> done and blocked -> done directly (the active step
// encodes "work happened"). For a task being closed in one shot, walk through
// active so the invariant holds without forcing every caller to do it manually.

export const closeTask = (id: string): void => {
  const task = findTaskById(id);
  if (!task) throw new Error(`Task not found: ${id}`);
  if (task.frontmatter.status === 'open' || task.frontmatter.status === 'blocked') {
    updateTask(id, { status: 'active' });
  }
  updateTask(id, { status: 'done' });
};

// ── Append Thread ─────────────────────────────────────────────────────
// Surgical: appends raw text to end of file. Body is never parsed.

export const appendThread = (id: string, author: string, message: string, type: ThreadEntry['type'] = 'info'): void => {
  const task = findTaskById(id);
  if (!task) throw new Error(`Task not found: ${id}`);

  // Auto-link bare task IDs in the message body so cross-task references render
  // as wikilinks. The CLI keeps bare IDs as canonical
  // input; rewriting happens at write-time only.
  const linkedMessage = rewriteLinks(message, buildTaskMap());
  appendThreadToDisk(task.filePath, type, author, linkedMessage);
  writeDashboardSafe();
};
