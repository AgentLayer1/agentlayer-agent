import { FOLDERS } from '@/config';
import { readProposalLedger } from '@/proposals/ledger';
import { showingNow } from '@/proposals/rules';
import { isoMs, todayDate } from '@/shared/date';
import { buildWork } from '@/work/build';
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

/**
 * What the tasks responsibility reads, as one digest: the day, every task's state, the sessions open, its own cards
 * showing, and whether the summary is stale. While it holds, a run would propose the same, so none is spent.
 */
export const tasksFingerprint = (now: Date, sessions: string, writtenAt: string = summaryWrittenAt()): string => {
  const inputs = {
    day: todayDate(now),
    tasks: buildWork().tasks.map((task) => `${task.id}:${task.status}:${task.priority}:${task.due}:${task.updated}`),
    // A session by its id, branch and topic: what it is working on, never its age or latest words, which change each read.
    sessions: sessions
      .split('\n')
      .map((line) => line.split(' · '))
      .filter(([id]) => Boolean(id?.trim()))
      .map(([id, , , branch, topic]) => [id, branch, topic].join(' · '))
      .sort(),
    cards: showingNow(readProposalLedger(), now)
      .filter((card) => card.responsibility === 'tasks')
      .map(({ id }) => id),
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

/** The tasks responsibility's own sections of its brief. */
export const tasksSection = (now: Date, writtenAt: string = summaryWrittenAt()): string =>
  ['### The tasks summary', '', summaryLine(writtenAt, now), ...endedSection()].join('\n');
