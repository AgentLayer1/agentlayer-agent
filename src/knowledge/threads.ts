import { FILES } from '@/config';
import { stripMarkdown } from '@/shared/text';
import { TASK_REF } from '@/tasks/prefix';
import { existsSync, readFileSync } from 'node:fs';

/** One piece of work in progress, as the brain's `## Active Threads` says it: each refresh rewrites these. */
export interface ActiveThread {
  readonly title: string;
  /** Where it stands. */
  readonly state: string;
  /** What comes next, and whose it is; '' when the line doesn't say. */
  readonly next: string;
  /** The tasks it names beside its title. */
  readonly tasks: readonly string[];
}

// A name, the tasks it links when they stand outside it, a dash, and where it stands.
const BULLET = /^[-*] \*\*(.+?)\*\*((?:[\s,·(]*\[\[[^\]]+\]\]\)?)*)\s*[—–-]\s*(.+)$/;
const TASK_IDS = new RegExp(`\\b${TASK_REF}\\b`, 'g');
// The ids a title carries in brackets, and the article a line ends by pointing at, are for the brain, not for a glance.
const TITLE_IDS = new RegExp(`\\s*\\((?:${TASK_REF})(?:,\\s*${TASK_REF})*\\)`, 'g');
const POINTER = /\s*→\s*(?:\[\[[^\]]+\]\][\s,·]*)+\.?$/;

const sentence = (text: string): string => {
  const plain = stripMarkdown(text).trim();
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};

/** The threads in a memory index's text, in its order. A line of another shape is left out. */
export const parseThreads = (index: string): ActiveThread[] => {
  const [, section = ''] = /^## Active Threads[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(index) ?? [];
  return section.split('\n').flatMap((line) => {
    const [, title = '', links = '', text = ''] = BULLET.exec(line.trim()) ?? [];
    if (!title) {
      return [];
    }
    const [state = '', ...rest] = text.replace(POINTER, '').split(/\bNext:\s*/);
    return [
      {
        title: stripMarkdown(title.replace(TITLE_IDS, '')).trim(),
        state: sentence(state),
        next: sentence(rest.join('Next: ')),
        tasks: [...new Set(`${title} ${links}`.match(TASK_IDS))]
      }
    ];
  });
};

export const activeThreads = (): ActiveThread[] => (existsSync(FILES.MEMORY) ? parseThreads(readFileSync(FILES.MEMORY, 'utf-8')) : []);
