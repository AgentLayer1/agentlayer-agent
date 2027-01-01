import { FILES, FOLDERS } from '@/config';
import { finishBrainRefresh, startBrainRefresh, summariesSinceFlywheel } from '@/heartbeat/brain-refresh';
import { readCadence } from '@/shared/cadence';
import { valueAt } from '@/shared/json-block';
import { pluginName, RUNTIME_DIR } from '@/shared/naming';
import { SyncKind, takeSyncLock } from '@/shared/sync-lock';
import { createTask, updateTask } from '@/tasks/mutate';
import { findTaskById } from '@/tasks/scan';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const saved = process.env.AGENT_HOME;
let home = '';
const put = (file: string, text: string): string => {
  const path = join(home, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};
const git = (...args: string[]): string => execFileSync('git', ['-C', home, ...args], { encoding: 'utf-8' }).trim();
const rebuild = async (): Promise<object> => ({ path: 'dashboard.html' });

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'brain-refresh-')));
  process.env.AGENT_HOME = home;
  put(`${RUNTIME_DIR}/version.json`, JSON.stringify({ plugin: pluginName() }));
  put('.gitignore', `${RUNTIME_DIR}/*\n`);
  put('knowledge/index.md', '# Index\n');
  mkdirSync(join(home, 'projects', 'acme', 'tasks'), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'ada@acme.example');
  git('config', 'user.name', 'Ada');
  git('add', '-A');
  git('commit', '-qm', 'first');
});
afterEach(() => {
  process.env.AGENT_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

describe('the brain refresh', () => {
  test('saves the home first, then its own work, and leaves the lock free', async () => {
    put('knowledge/index.md', '# Index, edited before the run\n');
    expect(valueAt(await startBrainRefresh(), 'snapshot', 'status')).toBe('COMMITTED');
    expect(existsSync(FILES.SYNC_LOCK)).toBe(true);
    put('knowledge/memory/2026-12-10.md', '# Compiled\n');
    const done = await finishBrainRefresh(rebuild);
    expect(valueAt(done, 'history', 'status')).toBe('COMMITTED');
    expect(git('log', '--format=%s').split('\n')).toEqual([
      'Sync: update knowledge',
      'Sync: save the home before the run',
      'first'
    ]);
    expect(existsSync(FILES.SYNC_LOCK)).toBe(false);
    expect(readCadence()['brain-refresh'], 'recorded as a refresh, never as a sync').toBeDefined();
    expect(readCadence().sync).toBeUndefined();
  });

  test('a history step that fails is named, and the lock is free all the same', async () => {
    await startBrainRefresh();
    rmSync(join(home, '.state', 'version.json'));
    expect(valueAt(await finishBrainRefresh(rebuild), 'history', 'failed')).toContain('commit-brain.ts');
    expect(existsSync(FILES.SYNC_LOCK)).toBe(false);
  });

  test("never runs the repository's own hooks", async () => {
    const ran = join(home, 'hook-ran');
    ['pre-commit', 'post-commit'].forEach((hook) =>
      chmodSync(put(`.git/hooks/${hook}`, `#!/bin/sh\ntouch '${ran}'\n`), 0o755)
    );
    put('knowledge/index.md', '# Changed\n');
    await startBrainRefresh();
    put('knowledge/index.md', '# Changed again\n');
    await finishBrainRefresh(rebuild);
    expect(git('log', '--format=%s').split('\n')).toHaveLength(3);
    expect(existsSync(ran)).toBe(false);
    git('commit', '-q', '--allow-empty', '-m', 'by hand');
    expect(existsSync(ran), 'the same hook does run for anyone else').toBe(true);
  });

  test("stands aside for a running sync, and never closes one that isn't its own", async () => {
    const sync = takeSyncLock(SyncKind.Sync);
    put('knowledge/index.md', '# Mid-sync\n');
    expect(await startBrainRefresh()).toMatchObject({ status: 'SYNC_RUNNING', holder: { kind: 'sync' } });
    await expect(finishBrainRefresh(rebuild)).rejects.toThrow('No brain refresh is running');
    expect([sync.taken, existsSync(FILES.SYNC_LOCK)]).toEqual([true, true]);
    expect(git('log', '--format=%s')).toBe('first');
  });

  test('files closed tasks away and names one it could not', async () => {
    const add = (title: string) =>
      createTask({ project: 'acme', title, description: 'x', assignee: ['user'] }).frontmatter.id;
    const [open, closed, clash] = [add('Still open'), add('Finished'), add('Named twice')];
    [closed, clash].forEach((id) => updateTask(id, { status: 'cancelled' }));
    const taken = findTaskById(clash)?.filePath ?? '';
    put(`projects/acme/tasks/archive/${taken.split('/').at(-1)}`, 'an older file');
    await startBrainRefresh();
    expect(valueAt(await finishBrainRefresh(rebuild), 'archive')).toEqual({ archived: [closed], left: [clash] });
    const tasks = join(FOLDERS.PROJECTS, 'acme', 'tasks');
    expect(existsSync(findTaskById(open)?.filePath ?? '')).toBe(true);
    expect([...new Bun.Glob(`archive/${closed}-*.md`).scanSync(tasks)]).toHaveLength(1);
  });

  test('a page that breaks costs neither the history nor the lock', async () => {
    await startBrainRefresh();
    put('knowledge/index.md', '# Kept\n');
    const done = await finishBrainRefresh(async () => {
      throw new Error('no template');
    });
    expect(done).toMatchObject({ dashboard: { failed: 'no template' }, history: { status: 'COMMITTED' } });
    expect(existsSync(FILES.SYNC_LOCK)).toBe(false);
  });
});

describe('the summaries to catch up on', () => {
  const summary = (day: string, writtenAt: string): string => {
    const path = put(`knowledge/memory/${day}.md`, day);
    utimesSync(path, new Date(writtenAt), new Date(writtenAt));
    return path;
  };

  test('are those written since the last flywheel report was, whatever day they cover', () => {
    summary('2026-12-08', '2026-12-08T10:00:00Z');
    const late = summary('2026-12-07', '2026-12-09T10:00:00Z');
    put('reports/briefings/2026-12-09-0900-flywheel.md', '---\ncreated: 2026-12-09T09:00:00Z\n---\n');
    put('reports/briefings/2026-12-01-0900-flywheel.md', '---\ncreated: "2026-12-01T09:00:00Z"\n---\n');
    expect(summariesSinceFlywheel(new Date('2026-12-10T00:00:00Z'))).toEqual([late]);
  });

  test('reach back a week when no flywheel ever ran', () => {
    summary('2026-12-01', '2026-12-01T10:00:00Z');
    const recent = summary('2026-12-08', '2026-12-08T10:00:00Z');
    expect(summariesSinceFlywheel(new Date('2026-12-10T00:00:00Z'))).toEqual([recent]);
  });
});
