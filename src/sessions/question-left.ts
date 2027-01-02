import type { HostSession } from '@/hosts/sessions';
import { stripMarkdown } from '@/shared/text';
import { oneLine } from './info';

const QUESTION_MAX = 160;
const CONTEXT_MAX = 400;

const plain = (text = ''): string => stripMarkdown(text).replace(/\s+/g, ' ').trim();

// A list's line, or the indented rest of one.
const LISTED = /^\s*(?:[-*+]|\d+[.)]|[a-z][.)])\s|^\s{2,}\S/;
// A line that isn't the session speaking: blank, a quote, a heading, a code fence, or a table's.
const NOT_SAID = /^\s*(?:$|>|#|```|~~~)|\|/;
const QUOTED = /^\s*>/;
// The mark last of all, whatever bold or italics close after it: not inside code, quotes or a link's address.
const ASKS = /[?؟？][*_]*$/;
const IN_ADDRESS = /\bhttps?:\S*$/;

export interface QuestionLeft {
  readonly question: string;
  /** What led up to it, and the choices listed after it. */
  readonly context: string;
  /** Which of the agent's turns asked it: the same words asked again are another question. */
  readonly turn: number;
  readonly hasChoices: boolean;
}

/**
 * The question a session ended on, in its own prose, its choices listed after it or not; null when its last word is the
 * operator's, or asks nothing. Where the prose is in doubt it finds none: a card missed costs less than a wrong one.
 */
export const questionLeft = ({ turns }: Pick<HostSession, 'turns'>): QuestionLeft | null => {
  const said = turns.filter((turn) => !turn.background && !turn.injected);
  const last = said.at(-1);
  const lines = last?.role === 'assistant' ? last.text.trimEnd().split('\n') : [];
  const end = lines.findLastIndex((line) => line.trim() && !LISTED.test(line)) + 1;
  const start = lines.slice(0, end).findLastIndex((line) => NOT_SAID.test(line)) + 1;
  const closing = lines.slice(start, end).join('\n').trim();
  // A line right under a quote still belongs to it.
  if (!ASKS.test(closing) || IN_ADDRESS.test(closing) || QUOTED.test(lines[start - 1] ?? '')) {
    return null;
  }
  const sentences = plain(closing).split(/(?<=[.!?:؟])\s+|(?<=[。！？])(?!$)/);
  const paragraphs = lines.slice(0, start).join('\n').trim().split(/\n\s*\n/);
  const before = sentences.slice(0, -1).join(' ') || plain(paragraphs.at(-1));
  const choices = plain(lines.slice(end).join('\n'));
  return {
    question: oneLine(sentences.at(-1), QUESTION_MAX),
    context: oneLine([before, choices].filter(Boolean).join(' '), CONTEXT_MAX),
    turn: said.filter(({ role }) => role === 'assistant').length,
    hasChoices: choices !== ''
  };
};
