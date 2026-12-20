import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FOLDERS } from '@/config';
import { runClick } from '@/workstations/command';

test("a Folder click opens nothing when the listed project is a file, not a folder, so open never launches it", async () => {
  const plain = join(FOLDERS.HOME, 'projects', 'plain');
  mkdirSync(join(FOLDERS.HOME, 'projects'), { recursive: true });
  writeFileSync(plain, '#!/bin/sh\n');
  const href = pathToFileURL(plain).href;
  mkdirSync(FOLDERS.SIDEBAR_FEED, { recursive: true });
  writeFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), JSON.stringify({ folder: pathToFileURL(FOLDERS.HOME).href, projects: [{ folder: href }] }));
  expect(await runClick({ kind: 'open', href })).toEqual({ status: 'failed', line: 'Refused: not one of this agent’s folders.' });
});
