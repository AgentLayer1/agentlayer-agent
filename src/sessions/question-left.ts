import type { HostSession } from '@/hosts/sessions';
import { stripMarkdown } from '@/shared/text';

const QUESTION_MAX = 160;
const CONTEXT_MAX = 400;

const plain = (text = ''): string => stripMarkdown(text).replace(/\s+/g, ' ').trim();
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * The question a session ended on, with what led up to it; null when its last word is the operator's, or asks nothing.
 */
export const questionLeft = ({ turns }: Pick<HostSession, 'turns'>): { question: string; context: string } | null => {
  const last = turns.filter((turn) => !turn.background && !turn.injected).at(-1);
  const paragraphs = last?.role === 'assistant' ? last.text.trim().split(/\n\s*\n/) : [];
  const closing = plain(paragraphs.at(-1));
  if (!closing.endsWith('?')) {
    return null;
  }
  const sentences = closing.split(/(?<=[.!?:])\s+/);
  const before = sentences.slice(0, -1).join(' ') || plain(paragraphs.at(-2));
  return { question: cut(sentences.at(-1) ?? '', QUESTION_MAX), context: cut(before, CONTEXT_MAX) };
};
