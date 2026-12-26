import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FOLDERS } from '@/config';
import { runClick, runSidebarCommand } from '@/workstations/command';

const station = (opened: string[]) => ({ openFile: (_home: string, path: string) => void opened.push(path) });

test('a file is never launched: with no workstation it is refused, with one it goes to that', async () => {
  const plain = join(FOLDERS.HOME, 'projects', 'plain');
  mkdirSync(join(FOLDERS.HOME, 'projects'), { recursive: true });
  writeFileSync(plain, '#!/bin/sh\n');
  const href = pathToFileURL(plain).href;
  mkdirSync(FOLDERS.SIDEBAR_FEED, { recursive: true });
  writeFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), JSON.stringify({ folder: pathToFileURL(FOLDERS.HOME).href, projects: [{ folder: href }] }));
  expect((await runClick({ kind: 'open', href }, undefined)).status).toBe('failed');
  const opened: string[] = [];
  expect(await runClick({ kind: 'open', href }, station(opened))).toEqual({ status: 'applied', line: 'Opened plain.' });
  expect(opened).toEqual([realpathSync(plain)]);
  expect((await runClick({ kind: 'open', href: pathToFileURL(tmpdir()).href }, station(opened))).status, 'a folder outside the home').toBe('failed');
  expect(opened).toHaveLength(1);
});

test('a listed folder is revealed, never opened: an app bundle is a folder too, and `open` would launch it', async () => {
  const bundle = join(FOLDERS.HOME, 'projects', 'Notes.app');
  mkdirSync(bundle, { recursive: true });
  const href = pathToFileURL(bundle).href;
  mkdirSync(FOLDERS.SIDEBAR_FEED, { recursive: true });
  writeFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), JSON.stringify({ projects: [{ folder: href }] }));
  const succeeded = Bun.spawnSync(['/usr/bin/true']);
  const spawn = spyOn(Bun, 'spawnSync').mockReturnValue(succeeded);
  try {
    expect(await runClick({ kind: 'open', href }, undefined)).toEqual({ status: 'applied', line: 'Showed Notes.app in Finder.' });
    expect(spawn.mock.calls.map(([command]) => command)).toEqual([['/usr/bin/open', '-R', bundle]]);
  } finally {
    spawn.mockRestore();
  }
});

test('`sidebar page` prints the plugin’s own page, whatever the copy in the home says', async () => {
  writeFileSync(join(FOLDERS.HOME, 'dashboard.sidebar.html'), 'edited by an agent');
  const write = spyOn(Bun, 'write').mockResolvedValue(0);
  try {
    expect(await runSidebarCommand(['page'])).toBe(0);
    const printed = write.mock.calls.find(([to]) => Object.is(to, Bun.stdout))?.[1];
    expect(String(printed)).toStartWith('<!doctype html>');
  } finally {
    write.mockRestore();
  }
});
