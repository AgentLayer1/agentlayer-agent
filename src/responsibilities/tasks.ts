import { FOLDERS } from '@/config';
import { isShown } from '@/messages/choices';
import { subjectsIn } from '@/messages/subject';
import { readProposalLedger, type Proposal, type ProposalLedger } from '@/proposals/ledger';
import { answeredLately } from '@/proposals/rules';
import { isoMs, todayDate } from '@/shared/date';
import { readTasks } from '@/work/build';
import type { WorkTask } from '@/work/model';
import { parseTasksSummary } from '@/work/summary';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SUMMARY_STALE_MS = 6 * 60 * 60 * 1000;

/** When the tasks summary at the top of TASKS.md was written, '' with none. */
export const summaryWrittenAt = (): string => {
  const path = resolve(FOLDERS.PROJECTS, 'TASKS.md');
  return existsSync(path) ? (parseTasksSummary(readFileSync(path, 'utf-8'))?.writtenAt ?? '') : '';
};

/** What the tasks responsibility is told about the summary at the top of TASKS.md: write it, rewrite it, or leave it. */
export const summaryLine = (writtenAt: string, now: Date): string => {
  const how = `as ${resolve(FOLDERS.ROOT, 'skills', 'sync', 'references', 'tasks-summary.md')} describes, \`by the heartbeat\``;
  if (!writtenAt) {
    return `The tasks summary is missing: write it first, ${how}.`;
  }
  return now.getTime() - isoMs(writtenAt) >= SUMMARY_STALE_MS
    ? `The tasks summary was written ${writtenAt}, six or more hours ago: rewrite it first, ${how}.`
    : `The tasks summary was written ${writtenAt}: leave it.`;
};

const showingCards = ({ proposals }: ProposalLedger, now: Date): Proposal[] =>
  proposals.filter(({ state, laterUntil }) => state === 'waiting' && isShown(laterUntil, now.getTime()));

/** The tasks with more than one of `cards`, each with its own, oldest first; one that closes its task counts too. */
const sharedTasks = (tasks: readonly WorkTask[], cards: readonly Proposal[]): { task: WorkTask; cards: Proposal[] }[] => {
  const aboutOf = subjectsIn(tasks);
  const abouts = cards.map((card) => ({ card, about: aboutOf(card) }));
  return tasks
    .map((task) => ({ task, cards: abouts.flatMap(({ card, about }) => (about === task.id.toLowerCase() ? [card] : [])) }))
    .filter((shared) => shared.cards.length > 1);
};

/**
 * What the tasks responsibility reads, as one digest: the day, every task's state, the sessions open, its own cards
 * showing, every card on a task that has several, what the operator answered lately, and whether the summary is stale.
 * While it holds, a run would propose the same, so none is spent.
 */
export const tasksFingerprint = (
  now: Date,
  sessions: string,
  writtenAt: string = summaryWrittenAt(),
  tasks: readonly WorkTask[] = readTasks().tasks
): string => {
  const ledger = readProposalLedger();
  const cards = showingCards(ledger, now);
  const inputs = {
    day: todayDate(now),
    tasks: tasks.map((task) => `${task.id}:${task.status}:${task.priority}:${task.due}:${task.updated}`),
    // A session by its id, branch and topic: what it is working on, never its age or latest words, which change each read.
    sessions: sessions
      .split('\n')
      .map((line) => line.split(' · '))
      .filter(([id]) => Boolean(id?.trim()))
      .map(([id, , , branch, topic]) => [id, branch, topic].join(' · '))
      .sort(),
    cards: cards.filter((card) => card.responsibility === 'tasks').map(({ id }) => id),
    answers: answeredLately(ledger, now).map(({ id, answer }) => `${id}:${answer.at}`),
    shared: sharedTasks(tasks, cards).map((shared) => shared.cards.map(({ id }) => id)),
    summaryStale: !writtenAt || now.getTime() - isoMs(writtenAt) >= SUMMARY_STALE_MS
  };
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
};

const endedSection = (): string[] => {
  const ended = readProposalLedger().proposals.filter(
    ({ responsibility, retiredBy }) => responsibility === 'tasks' && retiredBy
  );
  return ended.length
    ? [
        '',
        '### Your cards an ended pull request retired',
        '',
        "GitHub says so, whatever the task's file still reads. Never propose one again as it was: propose only what its task has left to do now, if anything.",
        '',
        ...ended.map(({ title, source, retiredBy }) => `- ${title} (${source}): ${retiredBy}`)
      ]
    : [];
};

const sharedSection = (now: Date, tasks: readonly WorkTask[]): string[] => {
  const shared = sharedTasks(tasks, showingCards(readProposalLedger(), now));
  return shared.length
    ? [
        '',
        '### Tasks with more than one card',
        '',
        ...shared.flatMap(({ task, cards }) => [
          `- ${task.id} · ${task.title}`,
          ...cards.map(({ id, createdAt, responsibility, title, trigger }) => `  - ${id} · ${createdAt.slice(0, 16)} · ${responsibility || 'a session'} · ${title}: ${trigger}`)
        ])
      ]
    : [];
};

/** The tasks responsibility's own sections of its brief. */
export const tasksSection = (
  now: Date,
  writtenAt: string = summaryWrittenAt(),
  tasks: readonly WorkTask[] = readTasks().tasks
): string =>
  ['### The tasks summary', '', summaryLine(writtenAt, now), ...sharedSection(now, tasks), ...endedSection()].join('\n');
