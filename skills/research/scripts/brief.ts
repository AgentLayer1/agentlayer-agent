/**
 * Checks the briefs a research run hands its readers before any of them leaves the session.
 *
 *   bun brief.ts check <briefs.md>   exit 1 naming each line that carries something private
 */

import { existsSync } from 'node:fs';
import { carriesEmail, carriesPrivateName, privateNames } from '../../../mods/shared/private-names';
import { FILES, FOLDERS } from '../../../src/config';
import { readMergedSettings } from '../../../src/home/settings-scope';
import { workRootsOf } from '../../../src/home/work-roots';
import { redactSecrets } from '../../../src/knowledge/utils';
import { readText, readTextIfExists } from '../../../src/shared/text';

const TASK_ID = /\b[a-z]{2}-\d{3}\b/i;
// A date or a span of years is a fact a search needs; seven digits run together, or split only by separators, read as a phone.
const DATE = /\b\d{4}-\d{2}-\d{2}\b|\b(?:19|20)\d{2}\s*-\s*(?:19|20)\d{2}\b/g;
const PHONE = /(?:\+?\d[\s\-.()]*){7,}/;
// A source's address is already public, and its item ids and paths often run to seven digits or more.
const SOURCE_URL = /https?:\/\/[^\s"'<>]+/gi;

interface Refusal {
  line: number;
  text: string;
  reason: string;
}

const reasonFor = (text: string, names: readonly string[]): string | undefined => {
  if (redactSecrets(text) !== text) {
    return 'a secret or key';
  }
  if (carriesEmail(text)) {
    return 'an email address';
  }
  if (PHONE.test(text.replace(SOURCE_URL, 'URL').replace(DATE, ''))) {
    return 'a long number (a phone, an account or registration number)';
  }
  if (TASK_ID.test(text)) {
    return 'a task id from the home';
  }
  return carriesPrivateName(text, names) ? 'a private name from the home or its code folders' : undefined;
};

/**
 * Every line of the briefs that carries something private, judged against the names the home's own folders reveal,
 * less what the operator made public in `knowledge/public.md`.
 */
export const refusals = (briefs: string, names: readonly string[]): Refusal[] =>
  briefs.split('\n').flatMap((text, index) => {
    const reason = reasonFor(text, names);
    return reason ? [{ line: index + 1, text, reason }] : [];
  });

/** The private names for this home: its own folder and every folder it works in outside it, as the scout's are. */
export const homeNames = (): string[] => {
  const roots = workRootsOf(FOLDERS.HOME, readMergedSettings(FOLDERS.HOME).merged);
  return privateNames([FOLDERS.HOME, ...roots], readTextIfExists(FILES.PUBLIC));
};

if (import.meta.main) {
  const [command, path] = process.argv.slice(2);
  if (command !== 'check' || !path || !existsSync(path)) {
    console.error('usage: bun brief.ts check <briefs.md>');
    process.exit(1);
  }
  const found = refusals(readText(path), homeNames());
  found.forEach(({ line, text, reason }) => console.error(`line ${line}: ${reason}: ${text.trim().slice(0, 120)}`));
  if (found.length) {
    console.error('Generalise each line (or drop the detail) and check again. Nothing private reaches a reader.');
    process.exit(1);
  }
  console.log('ok');
}
