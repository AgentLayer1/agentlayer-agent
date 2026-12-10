import { FOLDERS } from '@/config';
import { resolve } from 'node:path';

const pluginPath = (...parts: string[]): string => resolve(FOLDERS.ROOT, ...parts);

/**
 * The refresh agent's task: the sync skill's brain refresh, read from the skill itself.
 */
export const refreshTask = (): string =>
  [
    `Run the heartbeat's brain refresh. Read ${pluginPath('skills', 'sync', 'SKILL.md')}, then do what its "Brain refresh (\`brain\`)" section says and nothing else, reading each protocol step it names in the file it names.`,
    `Wherever the skill names CLAUDE_PLUGIN_ROOT, it is ${FOLDERS.ROOT}. The home is ${FOLDERS.HOME}.`,
    'You run unattended: nobody can answer a question. End with the section\'s one line, and nothing after it.'
  ].join('\n\n');
