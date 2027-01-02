import type { HeartbeatView } from '@/heartbeat/view';
import { OUTCOME, type Outcome } from '@/responsibilities/rules';
import { DAY_MS, nowISO } from '@/shared/date';

/** How each end reads in the runner's window, before the run's own line. */
const ENDED: Readonly<Record<Outcome, string>> = {
  [OUTCOME.changed]: 'done',
  [OUTCOME.quiet]: 'done',
  [OUTCOME.waiting]: 'is waiting',
  [OUTCOME.needsYou]: 'needs you',
  [OUTCOME.error]: 'failed',
  [OUTCOME.interrupted]: 'was cut off'
};
const LONGEST = 200;

/** A line for a terminal: a job's words are a model's, so nothing in them may move the cursor or start another line. */
const plain = (text: string): string => {
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1)}…` : line;
};

const stamp = (at: number): { day: string; clock: string } => {
  const iso = nowISO(new Date(at));
  return { day: iso.slice(0, 10), clock: iso.slice(11, 16) };
};

export const startedLine = (job: string, at: number): string => `${stamp(at).clock}  ${plain(job)} started`;

/** A job's end as the tick recorded it; only that it ended when the record can't be read. */
export const endedLine = (job: string, view: HeartbeatView | null, at: number): string => {
  const record = view?.recent.find((each) => each.job === job && each.outcome !== 'skipped');
  const word = Object.entries(ENDED).find(([outcome]) => outcome === record?.outcome)?.[1];
  return `${stamp(at).clock}  ${plain(job)} ${word ?? 'ended'}${record?.line ? `: ${plain(record.line)}` : ''}`;
};

export const nextLine = (view: HeartbeatView | null, at: number): string | undefined => {
  const [next] = view?.next ?? [];
  if (!next) {
    return undefined;
  }
  const { day, clock } = stamp(Date.parse(next.at));
  const when = day === stamp(at).day ? '' : day === stamp(at + DAY_MS).day ? 'tomorrow ' : `${day} `;
  return `Next: ${plain(next.job)} ${when}${clock}`;
};
