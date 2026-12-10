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

const summaryWrittenAt = (): string => {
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
export const tasksFingerprint = (now: Date, sessions: string): string => {
  const writtenAt = summaryWrittenAt();
  const inputs = {
    day: todayDate(now),
    tasks: buildWork().tasks.map((task) => `${task.id}:${task.status}:${task.priority}:${task.due}:${task.updated}`),
    sessions: sessions
      .split('\n')
      .map((line) => line.split(' ')[0] ?? '')
      .filter(Boolean)
      .sort(),
    cards: showingNow(readProposalLedger(), now)
      .filter((card) => card.responsibility === 'tasks')
      .map(({ id }) => id),
    summaryStale: !writtenAt || now.getTime() - isoMs(writtenAt) >= SUMMARY_STALE_MS
  };
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
};

/** The tasks responsibility's own section of its brief. */
export const tasksSection = (now: Date): string => ['### The tasks summary', '', summaryLine(summaryWrittenAt(), now)].join('\n');
