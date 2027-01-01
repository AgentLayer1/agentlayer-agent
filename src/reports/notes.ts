import { FOLDERS } from '@/config';
import { chosenHost } from '@/hosts/chosen';
import type { NoteAdapter } from '@/notes/adapter';
import { slugify } from '@/shared/text';
import { writeReport } from './reports';

/**
 * Every note as a report in `reports/notes/`, so a home with no other way to hear from the agent still keeps them.
 */
export const reportAdapter: NoteAdapter = {
  name: 'report',
  always: true,
  available: () => true,
  deliver: async (note) => {
    const sources = note.sources.map((url) => `- ${url}`).join('\n');
    const start = `\n\nStart it from the sidebar's inbox${chosenHost(FOLDERS.HOME).engine ? '' : `, or with \`/message start ${note.id}\` in a session`}.`;
    await writeReport({
      category: 'notes',
      slug: slugify(note.title) || 'note',
      title: note.title,
      skill: 'notes',
      status: 'findings',
      body: `${note.body}\n\n**Next:** ${note.next}${start}\n\n## Sources\n\n${sources}\n`,
      extra: { note: note.id, lens: note.lens, source: note.source }
    });
  }
};
