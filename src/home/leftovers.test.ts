import { BROWSER, FILES, FOLDERS } from '@/config';
import { newBackup } from '@/home/backups';
import { BACKUPS_KEPT, clearLeftovers, findLeftovers, RETIRED } from '@/home/leftovers';
import { DAY_MS } from '@/shared/date';
import { pluginName } from '@/shared/naming';
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';

const MARKER = 'moved to .state/ledger/notes.json by the 1.4.0 upgrade; restart this session\n';

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'leftovers-'));
  dirs.push(dir);
  return dir;
};

const homeWith = (files: Record<string, string>, ageDays = 30): string => {
  const home = scratch();
  const at = new Date(Date.now() - ageDays * DAY_MS);
  Object.entries({ 'version.json': JSON.stringify({ plugin: pluginName() }), ...files }).forEach(([name, content]) => {
    const path = join(home, '.state', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    utimesSync(path, at, at);
  });
  return home;
};

const NOTHING = { retired: [], backups: [] };
const NOTHING_CLEARED = { ...NOTHING, failed: [] };

test('no path the plugin uses is on the list of what an upgrade deletes', () => {
  const inUse = [FILES, FOLDERS, BROWSER]
    .flatMap((paths): unknown[] => Object.values(paths))
    .filter((path) => typeof path === 'string')
    .map((path) => relative(FOLDERS.HOME, path))
    .filter((path) => path.startsWith(`.state${sep}`));
  expect(inUse).toContain(join('.state', 'ledger', 'proposals.json'));
  const deleted = inUse.filter((path) => RETIRED.some((retired) => path === retired.path || path.startsWith(retired.path + sep)));
  expect(deleted, 'take it off RETIRED, or use another path').toEqual([]);
});

describe('retired files', () => {
  test('all go, the live ones beside them stay, and a second run finds nothing', () => {
    const home = homeWith({
      'proposals.json/MOVED': MARKER,
      'notes.json/MOVED': MARKER,
      'notes.json/.DS_Store': '',
      'notices.json/MOVED': MARKER,
      'work.json': '{}',
      'cache/activity.json': '{}',
      'cache/heartbeat.json': '{}',
      'live/cmux/console.json': '{}',
      'live/heartbeat/runs.json': '{}',
      'ledger/notes.json': '{}'
    });
    const found = findLeftovers(home);
    const retired = ['proposals.json', 'notes.json', 'notices.json', 'work.json', 'cache/activity.json', 'live/cmux'];
    expect(found).toEqual({ retired: retired.map((name) => join('.state', name)), backups: [] });
    expect(clearLeftovers(home)).toEqual({ ...found, failed: [] });
    expect(readdirSync(join(home, '.state')).sort()).toEqual(['cache', 'ledger', 'live', 'version.json']);
    expect(readdirSync(join(home, '.state', 'cache'))).toEqual(['heartbeat.json']);
    expect(readdirSync(join(home, '.state', 'live'))).toEqual(['heartbeat']);
    expect(clearLeftovers(home)).toEqual(NOTHING_CLEARED);
  });

  test('an empty cmux folder goes', () => {
    const home = homeWith({});
    mkdirSync(join(home, '.state', 'live', 'cmux'), { recursive: true });
    expect(findLeftovers(home).retired).toEqual([join('.state', 'live', 'cmux')]);
  });

  test('a marker younger than a week stays', () => {
    expect(findLeftovers(homeWith({ 'notes.json/MOVED': MARKER }, 6))).toEqual(NOTHING);
    expect(findLeftovers(homeWith({ 'notes.json/MOVED': MARKER }, 8)).retired).toHaveLength(1);
  });

  test.each([
    ['a deck an old session wrote, which is a file', { 'notes.json': '{"notes":[{"id":"n-1"}]}' }],
    ['a marker folder that holds something else', { 'notes.json/MOVED': MARKER, 'notes.json/mine.md': 'mine' }],
    ['a MOVED note the plugin did not write', { 'notes.json/MOVED': 'mine' }],
    ['a folder where the retired file was', { 'work.json/mine.md': 'mine' }],
    ['a cmux folder that holds something else', { 'live/cmux/console.json': '{}', 'live/cmux/mine.json': '{}' }],
    ["another agent's home", { 'version.json': '{"plugin":"acme-agent"}', 'work.json': '{}' }],
    ['a folder with no plugin on record', { 'version.json': '{"version":3}', 'work.json': '{}' }]
  ])('stays: %s', (_, files) => {
    const home = homeWith(files);
    expect(clearLeftovers(home)).toEqual(NOTHING_CLEARED);
    Object.keys(files).forEach((name) => expect(existsSync(join(home, '.state', name))).toBe(true));
  });
});

describe('backups', () => {
  const numbered = Array.from(
    { length: BACKUPS_KEPT },
    (_, index) => `1.${index}.0-to-1.${index + 1}.0-202612${String(index + 10)}-090000`
  );
  const backupFiles = (names: string[]): Record<string, string> =>
    Object.fromEntries(names.map((name) => [`updates/${name}/AGENTS.md`, 'old']));
  const updatesOf = (home: string): string[] => readdirSync(join(home, '.state', 'updates')).sort();

  test('ten are left alone', () => {
    expect(findLeftovers(homeWith(backupFiles(numbered)))).toEqual(NOTHING);
  });

  test('every kind that copies the home counts, oldest going first by the time in the name', () => {
    const old = ['init-to-1.0.0-20260101-090000', 'codex-20260105-090000-a1B2c3', 'registration-20260107-090000'];
    const home = homeWith(backupFiles([...old, ...numbered]));
    const updates = join(home, '.state', 'updates');
    const madeByThePlugin = basename(newBackup(updates, 'baseline', new Date(2026, 0, 4, 9)));
    const now = new Date();
    utimesSync(join(updates, old[0] ?? ''), now, now);
    expect(clearLeftovers(home).backups.toSorted()).toEqual(
      [...old, madeByThePlugin].map((name) => join('.state', 'updates', name)).sort()
    );
    expect(updatesOf(home)).toEqual([...numbered].sort());
  });

  test("the operator's own files, notes and folders the plugin didn't name stay, however old", () => {
    const folders = [
      'agent-command-20260102090000',
      'agent-command-20260103-090000-a1B2c3',
      'cmux-20260106-090000-a1B2c3',
      'cmux-dock-20260106-090000-a1B2c3',
      'before-the-move',
      'codex-mine',
      '1.0.0-to-1.1.0-20260101-090000-keep-this'
    ];
    const files = ['automode-block.md', 'codex-user-config.md', 'baseline-20260101-090000-a1B2c4'];
    const home = homeWith({
      ...backupFiles([...folders, ...numbered]),
      ...Object.fromEntries(files.map((name) => [`updates/${name}`, 'a file, not a folder']))
    });
    expect(clearLeftovers(home)).toEqual(NOTHING_CLEARED);
    expect(updatesOf(home)).toEqual([...folders, ...files, ...numbered].sort());
  });

  test('a link inside a backup goes, and what it leads to stays', () => {
    const outside = scratch();
    writeFileSync(join(outside, 'kept.md'), 'kept');
    const oldest = 'codex-20260101-090000-a1B2c3';
    const home = homeWith(backupFiles([oldest, ...numbered]));
    symlinkSync(outside, join(home, '.state', 'updates', oldest, 'link'));
    expect(clearLeftovers(home).backups).toEqual([join('.state', 'updates', oldest)]);
    expect(existsSync(join(outside, 'kept.md'))).toBe(true);
  });
});

test('a linked folder is never followed, in the home or out of it', () => {
  const outside = scratch();
  const home = homeWith({ 'work.json': '{}' });
  const project = join(home, 'projects', 'acme');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'activity.json'), '{}');
  mkdirSync(join(outside, 'cmux'));
  symlinkSync(project, join(home, '.state', 'cache'));
  symlinkSync(outside, join(home, '.state', 'live'));
  expect(clearLeftovers(home)).toEqual({ ...NOTHING_CLEARED, retired: [join('.state', 'work.json')] });
  expect(existsSync(join(project, 'activity.json'))).toBe(true);
  expect(existsSync(join(outside, 'cmux'))).toBe(true);
});

test.skipIf(process.platform === 'win32')("what can't be read stays, what can't be deleted is reported, and the rest still go", () => {
  const home = homeWith({ 'work.json': '{}', 'cache/activity.json': '{}', 'live/cmux/console.json': '{}' });
  const [cache, cmux] = [join(home, '.state', 'cache'), join(home, '.state', 'live', 'cmux')];
  chmodSync(cache, 0o555);
  chmodSync(cmux, 0o000);
  const cleared = clearLeftovers(home);
  chmodSync(cache, 0o755);
  chmodSync(cmux, 0o755);
  expect(cleared.retired).toEqual([join('.state', 'work.json')]);
  expect(cleared.failed).toEqual([{ path: join('.state', 'cache', 'activity.json'), problem: expect.any(String) }]);
  expect(existsSync(join(cache, 'activity.json'))).toBe(true);
  expect(existsSync(join(cmux, 'console.json'))).toBe(true);
});
