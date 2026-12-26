import { isShown } from '@/messages/choices';
import type { Proposal } from '@/proposals/ledger';
import type { JobBook } from '@/responsibilities/ledger';

interface CardNotices {
  /** The book as the tick found it, and as it left it. */
  readonly before: JobBook;
  readonly after: JobBook;
  /** The jobs whose run already sends an alert of its own. */
  readonly alerted: ReadonlySet<string>;
  readonly proposals: readonly Proposal[];
  readonly nowMs: number;
}

/** One notice for each run that ended this tick and left cards, naming them. */
export const cardNotices = ({ before, after, alerted, proposals, nowMs }: CardNotices): { title: string; body: string }[] =>
  Object.entries(before.jobs).flatMap(([job, { run }]) => {
    const hasEnded = run !== undefined && after.jobs[job]?.history.some(({ runId }) => runId === run.id) === true;
    if (!hasEnded || alerted.has(job)) {
      return [];
    }
    const titles = proposals
      .filter(({ responsibility, state }) => responsibility === job && state === 'waiting')
      .filter(({ createdAt, laterUntil }) => Date.parse(createdAt) >= Date.parse(run.startedAt) && isShown(laterUntil, nowMs))
      .map(({ title }) => title);
    return titles.length === 0 ? [] : [{ title: titles.length === 1 ? 'Proposal' : `${titles.length} proposals`, body: titles.join('; ') }];
  });
