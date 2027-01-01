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
  ['the whole of one with no notes', 'Hi Ada,\n\nDid it come?', 'Hi Ada,\n\nDid it come?'],
  ['what stands above its one rule', 'Hi Ada.\n\n---\n\nRests on notes.md', 'Hi Ada.'],
  ['the same under any rule', 'Hi Ada.\n\n***\n\nRests on notes.md', 'Hi Ada.'],
  ['a heading underlined with dashes, whole', 'Reply\n---\n\nHi Ada.', 'Reply\n---\n\nHi Ada.'],
  ['nothing when the rules could be its own', 'Part one.\n\n---\n\nPart two.\n\n---\n\nRests on notes.md', '']
])('a card shows %s', (_what, body, shown) => {
  expect(read(body)).toBe(shown);
});
