import { isoMs } from '@/shared/date';
import { isRecord } from '@/shared/json-block';

/**
 * What choosing an option does. Code carries out each one, so a label can never do more than its row here: `note` keeps
 * the answer, `close` also closes the card's task, `again` asks once more some days on, `session` opens the card's session,
 * `reply` opens the session that asked again on it. Only code makes a card with a `reply`.
 */
export const DOES = { note: 'note', close: 'close', again: 'again', session: 'session', reply: 'reply' } as const;
export type Does = (typeof DOES)[keyof typeof DOES];

/** What a card posted through `proposal_add` may offer. */
export const OFFERED = [DOES.note, DOES.close, DOES.again, DOES.session] as const;

export interface AnswerOption {
  readonly label: string;
  readonly does: Does;
  /** In how many days `again` asks once more, counted from the press. */
  readonly inDays?: number;
}

/** What a card asks; its title is the question. */
export interface Question {
  readonly options: readonly AnswerOption[];
  /** The option its maker would choose, from 1; absent when nobody read the matter to choose one. */
  readonly pick?: number;
  /** Set on a question a session was left on: a `reply` and the operator's own words go there. */
  readonly asker?: Asker;
}

/** The Claude Code session that asked, and which of its turns did: an answer fits only while that one is still its last. */
export interface Asker {
  readonly session: string;
  readonly turn: number;
}

/** What the operator last answered: an option's label with its number from 1, or words of their own. */
export interface GivenAnswer {
  readonly words: string;
  readonly pick?: number;
  readonly at: string;
}

/** What the operator answered: an option by its number from 1, or words of their own. */
export type Reply = { readonly pick: number } | { readonly text: string };

export const ANSWER_MAX = 1000;
export const OPTIONS_MAX = 3;
export const LABEL_MAX = 60;
export const AGAIN_DAYS_MAX = 60;

/**
 * What a `reply` says, word for word: it goes into a conversation as the operator's, so a ledger can't word it, and no
 * more than yes, so it can't contradict "Should I wait?".
 */
export const YES = 'Yes';

const isCount = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0;

// Control characters, and those that reverse how a line reads, could show as more than text where the words go: a
// terminal, a task, a job's brief.
const UNSEEN = /(?!\n)[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

/** The operator's own words as they are kept: nothing unseen in them, no space around them. */
export const plainWords = (text: string): string => text.replace(UNSEEN, ' ').trim();

const parseOption = (data: unknown): AnswerOption[] => {
  const does = isRecord(data) ? Object.values(DOES).find((known) => known === data.does) : undefined;
  return isRecord(data) && does && typeof data.label === 'string'
    ? [{ label: data.label, does, ...(isCount(data.inDays) ? { inDays: data.inDays } : {}) }]
    : [];
};

const parseAsker = (data: unknown): Asker | undefined =>
  isRecord(data) && typeof data.session === 'string' && isCount(data.turn) ? { session: data.session, turn: data.turn } : undefined;

/** A card's question as its ledger holds it; undefined when it asks nothing, or when any part of it doesn't read. */
export const parseQuestion = (data: unknown): Question | undefined => {
  if (!isRecord(data) || !Array.isArray(data.options)) {
    return undefined;
  }
  const options = data.options.flatMap(parseOption);
  const asker = parseAsker(data.asker);
  const isWhole =
    options.length > 0 &&
    options.length === data.options.length &&
    (data.asker === undefined || asker !== undefined) &&
    (data.pick === undefined || (isCount(data.pick) && data.pick <= options.length)) &&
    options.every(({ does, inDays }) => does !== DOES.again || inDays) &&
    options.every(({ does, label }) => does !== DOES.reply || (asker && label === YES));
  return isWhole ? { options, ...(isCount(data.pick) ? { pick: data.pick } : {}), ...(asker ? { asker } : {}) } : undefined;
};

/** The answer a card's ledger holds; undefined when there is none, or when any part of it doesn't read. */
export const parseAnswer = (data: unknown): GivenAnswer | undefined =>
  isRecord(data) && typeof data.words === 'string' && typeof data.at === 'string' && isoMs(data.at) > 0 && (data.pick === undefined || isCount(data.pick))
    ? { words: data.words, at: data.at, ...(isCount(data.pick) ? { pick: data.pick } : {}) }
    : undefined;

/** What an option does, in words the code owns, shown under the label its card's maker wrote. */
export const doesText = ({ does, inDays = 1 }: AnswerOption, hasTask: boolean): string => {
  const kept = hasTask ? 'Notes it on the task' : 'Keeps your answer';
  return {
    note: kept,
    close: 'Notes it and closes the task',
    again: `${kept}, asks again ${inDays === 1 ? 'tomorrow' : `in ${inDays} days`}`,
    session: 'Opens a session',
    reply: 'Opens that session again'
  }[does];
};

/** What is wrong with a card's question, or '' when it can be asked. */
export const questionProblem = ({ title, options, pick, hasPrompt, hasOpenTask }: {
  title: string;
  options: readonly AnswerOption[];
  pick: number;
  hasPrompt: boolean;
  hasOpenTask: boolean;
}): string => {
  if (!/[?؟？]$/.test(title.trim())) {
    return 'a card with options asks one question, so its title ends with a question mark';
  }
  if (pick < 1 || pick > options.length) {
    return 'pick is the number of the option you would choose';
  }
  if (options.some(({ does, inDays }) => does === DOES.again && !inDays)) {
    return 'an option that asks again needs `in_days`';
  }
  if (options.some(({ does }) => does === DOES.close) && !hasOpenTask) {
    return 'an option that closes the task needs an open task as the source: task:<id>';
  }
  return options.some(({ does }) => does === DOES.session) && !hasPrompt ? 'an option that opens a session needs the prompt' : '';
};
