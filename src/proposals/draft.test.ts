import { FOLDERS } from '@/config';
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { draftText } from './draft';

const DRAFTS = resolve(FOLDERS.REPORTS, 'drafts');
const read = (body: string): string => {
  mkdirSync(DRAFTS, { recursive: true });
  writeFileSync(resolve(DRAFTS, 'x.md'), `---\ntitle: x\n---\n\n${body}\n`);
  return draftText('reports/drafts/x.md');
};
afterAll(() => rmSync(resolve(DRAFTS, 'x.md'), { force: true }));

test.each([
  ['what stands above its end line', 'Hi Ada,\n\nDid it come?\n\n<!-- notes -->\n\nRests on notes.md', 'Hi Ada,\n\nDid it come?'],
  ['its own rules with it', 'Part one.\n\n---\n\nPart two.\n\n<!-- notes -->\n', 'Part one.\n\n---\n\nPart two.'],
  ['nothing of one that never says where it ends', 'Hi Ada.\n\n## Notes\n\nNot checked.', ''],
  ['nothing of one that says it twice', 'Hi.\n<!-- notes -->\nx\n<!-- notes -->\ny', '']
])('a card shows %s', (_what, body, shown) => {
  expect(read(body)).toBe(shown);
});
