// Folder names that say nothing about the operator's work.
const GENERIC = new Set(['users', 'developer', 'documents', 'agents', 'library', 'private', 'local', 'state', 'personal', 'projects', 'desktop', 'downloads', 'code', 'work', 'repos', 'home']);

const squeezed = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The private names the engine shows every agent in its working directories (a client's, an employer's folder),
 * leaving out generic folder words and anything the operator made public. A scout's search or fetch, and a research
 * reader's brief, never carries one.
 */
export const privateNames = (paths: readonly string[], publicText: string): string[] => {
  const known = squeezed(publicText);
  // Whole folder names: their hyphenated parts are mostly ordinary words ("marketplace") a search needs.
  const words = paths.flatMap((path) => path.split('/'));
  return [...new Set(words.map(squeezed))].filter((word) => word.length >= 4 && !GENERIC.has(word) && !known.includes(word));
};

export const carriesPrivateName = (input: unknown, names: readonly string[]): boolean => {
  const text = squeezed(JSON.stringify(input) ?? '');
  return names.some((name) => text.includes(name));
};

const SHORT = 6;

/**
 * The same for a job's web search, which is about anything at all: a name shorter than `SHORT` counts only as a word of
 * its own, since a folder called "nova" would otherwise refuse every search about innovation.
 */
export const namesPrivateWord = (input: unknown, names: readonly string[]): boolean => {
  const text = (JSON.stringify(input) ?? '').replace(/\\[a-z"\\]/g, ' ');
  const words = text.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  return names.some((name) => (name.length < SHORT ? words.includes(name) : squeezed(text).includes(name)));
};

const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i;

/**
 * Whether a call's input carries an email address. The scout's searches and fetches never need one, and the account's
 * email is the one private fact the engine may still put in an agent's context.
 */
export const carriesEmail = (input: unknown): boolean => EMAIL.test(JSON.stringify(input) ?? '');

const PHONE = /(?:\+?\d[\s\-.()]*){7,}/;

/**
 * Whether text holds seven digits run together or apart only by separators, which reads as a phone number. Dates and
 * link ids read the same way, so a caller that allows them takes them out first.
 */
export const carriesPhone = (text: string): boolean => PHONE.test(text);
