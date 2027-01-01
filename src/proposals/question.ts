import { todayDate } from '@/shared/date';
import { isRecord } from '@/shared/json-block';

/**
 * What choosing an option does. Code carries out each one, so a label can never do more than its row here: `note` keeps
 * the answer, `close` also closes the card's task, `again` asks once more on a day, `session` opens the card's session,
 * `reply` hands it to the session that asked. Only code makes a card with a `reply`.
 */
export const DOES = { note: 'note', close: 'close', again: 'again', session: 'session', reply: 'reply' } as const;
export type Does = (typeof DOES)[keyof typeof DOES];

/** What a card posted through `proposal_add` may offer. */
export const OFFERED = [DOES.note, DOES.close, DOES.again, DOES.session] as const;

export interface AnswerOption {
  readonly label: string;
  readonly does: Does;
  /** The day `again` asks once more, `YYYY-MM-DD`. */
  readonly on?: string;
}

/** What the operator answered: an option by its number from 1, or words of their own. */
export type Reply = { readonly pick: number } | { readonly text: string };

export const ANSWER_MAX = 1000;
export const OPTIONS_MAX = 3;
export const LABEL_MAX = 60;

const isDay = (text: unknown): text is string => typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text));

const parseOption = (data: unknown): AnswerOption[] => {
  const does = isRecord(data) ? Object.values(DOES).find((known) => known === data.does) : undefined;
  return isRecord(data) && does && typeof data.label === 'string'
    ? [{ label: data.label, does, ...(isDay(data.on) ? { on: data.on } : {}) }]
    : [];
};

/** A card's options as its ledger holds them, [] when it asks nothing. One that doesn't read drops them all. */
export const parseOptions = (data: unknown): AnswerOption[] => {
  const options = Array.isArray(data) ? data.flatMap(parseOption) : [];
  return Array.isArray(data) && options.length === data.length ? options : [];
};

const dayText = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

/** What an option does, in words the code owns, shown under the label its card's maker wrote. */
export const doesText = ({ does, on = '' }: AnswerOption, hasTask: boolean): string => {
  const kept = hasTask ? 'Notes it on the task' : 'Keeps your answer';
  return {
    note: kept,
    close: 'Notes it and closes the task',
    again: `${kept}, asks again ${dayText(on)}`,
    session: 'Opens a session',
    reply: 'Tells the session that asked'
  }[does];
};

/** What is wrong with a card's question, or '' when it can be asked. */
export const questionProblem = (
  { title, options, pick, hasPrompt, hasOpenTask }: { title: string; options: readonly AnswerOption[]; pick: number; hasPrompt: boolean; hasOpenTask: boolean },
  now: Date
): string => {
  if (!title.trim().endsWith('?')) {
    return 'a card with options asks one question, so its title ends with a question mark';
  }
  if (pick < 1 || pick > options.length) {
    return 'pick is the number of the option you would choose';
  }
  if (options.some(({ does, on }) => does === DOES.again && !(isDay(on) && on > todayDate(now)))) {
    return 'an option that asks again needs `on`, a day after today';
  }
  if (options.some(({ does }) => does === DOES.close) && !hasOpenTask) {
    return 'an option that closes the task needs an open task as the source: task:<id>';
  }
  return options.some(({ does }) => does === DOES.session) && !hasPrompt ? 'an option that opens a session needs the prompt' : '';
};
