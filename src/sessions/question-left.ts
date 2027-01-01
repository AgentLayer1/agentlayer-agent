import type { HostSession } from '@/hosts/sessions';
import { stripMarkdown } from '@/shared/text';

const QUESTION_MAX = 160;
const CONTEXT_MAX = 400;

const plain = (text = ''): string => stripMarkdown(text).replace(/\s+/g, ' ').trim();
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

// A list's line, or the indented rest of one.
const LISTED = /^\s*(?:[-*+]|\d+[.)])\s|^\s{2,}\S/;
// A quote's, a table's or a heading's line: someone else's words, or no sentence.
const NOT_SAID = /^\s*[>|#]/;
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
 * operator's, or asks nothing.
 */
export const questionLeft = ({ turns }: Pick<HostSession, 'turns'>): QuestionLeft | null => {
  const said = turns.filter((turn) => !turn.background && !turn.injected);
  const last = said.at(-1);
  const lines = last?.role === 'assistant' ? last.text.trim().split('\n') : [];
  const end = lines.findLastIndex((line) => line.trim() && !LISTED.test(line)) + 1;
  const paragraphs = lines.slice(0, end).join('\n').split(/\n\s*\n/);
  const closing = paragraphs.at(-1)?.trim() ?? '';
  if (!ASKS.test(closing) || IN_ADDRESS.test(closing) || NOT_SAID.test(closing)) {
    return null;
  }
  const sentences = plain(closing).split(/(?<=[.!?:؟？。])\s+/);
  const before = sentences.slice(0, -1).join(' ') || plain(paragraphs.at(-2));
  const choices = plain(lines.slice(end).join('\n'));
  return {
    question: cut(sentences.at(-1) ?? '', QUESTION_MAX),
    context: cut([before, choices].filter(Boolean).join(' '), CONTEXT_MAX),
    turn: said.filter(({ role }) => role === 'assistant').length,
    hasChoices: choices !== ''
  };
};
