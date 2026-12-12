import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSession } from '@/live/live';
import type { SessionInfo } from './info';
import { rosterText } from './command';
import { gitFolderFacts, groupRoster, ROSTER_GROUP, type FolderLook } from './roster';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'roster-')));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const info = (id: string, fields: Partial<SessionInfo> = {}): SessionInfo => ({
  session_id: id,
  host: 'claude',
  file: `/sessions/${id}.jsonl`,
  title: `Work ${id}`,
  cwd: '/work/acme',
  git_branch: 'main',
  first_user_msg: 'start',
  recent_user_msgs: ['start'],
  last_assistant_text: null,
  last_checkpoint: null,
  turns_since_checkpoint: null,
  user_turns: 1,
  started: '2026-12-12T08:00:00Z',
  last_timestamp: '2026-12-12T09:00:00Z',
  last_active: '2026-12-12T09:00:00Z',
  minutes_ago: 60,
  resume: `claude --resume ${id}`,
  ...fields
});

const live = (sessionId: string, state: LiveSession['state'], beat = '2026-12-12T09:59:00Z'): LiveSession => ({
  host: 'claude',
  sessionId,
  state,
  since: beat,
  beat
});

const quiet = (): FolderLook => ({ worktree: null, facts: [] });

describe('the roster', () => {
  test('groups by what each session needs, never by a verdict, and keeps an open session with no transcript', () => {
    const rows = groupRoster({
      infos: [info('a-quiet'), info('b-asks'), info('c-works'), info('d-closed', { cwd: '/work/acme-invoices' })],
      live: [live('b-asks', 'needs-permission'), live('c-works', 'working'), live('e-new', 'waiting-input')],
      runnerSession: null,
      folderFacts: (folder) => (folder.endsWith('invoices') ? { worktree: folder, facts: ['2 local edits'] } : quiet())
    });
    expect(rows.map((row) => [row.id, row.group])).toEqual([
      ['e-new', ROSTER_GROUP.needsYou],
      ['b-asks', ROSTER_GROUP.needsYou],
      ['c-works', ROSTER_GROUP.working],
      ['d-closed', ROSTER_GROUP.review],
      ['a-quiet', ROSTER_GROUP.quieter]
    ]);
  });

  test('an open session with edits in its worktree is still at work, not up for closing', () => {
    const [row] = groupRoster({
      infos: [info('a', { cwd: '/work/acme-x' })],
      live: [live('a', 'idle')],
      runnerSession: null,
      folderFacts: () => ({ worktree: '/work/acme-x', facts: ['1 local edit'] })
    });
    expect(row?.group).toBe(ROSTER_GROUP.quieter);
    expect(row?.facts).toEqual(['1 local edit']);
  });

  test('two sessions in one worktree each say so; the runner is marked; a checkpoint gives the next step', () => {
    const checkpoint = '✓ wrote the export\n▷ next: run the totals test\n';
    const rows = groupRoster({
      infos: [
        info('a', { cwd: '/work/acme-x', last_checkpoint: checkpoint, turns_since_checkpoint: 0 }),
        info('b', { cwd: '/work/acme-x/src' }),
        info('home')
      ],
      live: [],
      runnerSession: 'home',
      folderFacts: (folder) => (folder.startsWith('/work/acme-x') ? { worktree: '/work/acme-x', facts: [] } : quiet())
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get('a')?.facts).toEqual(['1 other session in this worktree']);
    expect(byId.get('a')?.next).toBe('run the totals test');
    expect(byId.get('a')?.checkpoint, 'no ▶ and no ★: nothing left in progress').toEqual({
      state: 'done',
      promptsSince: 0
    });
    expect(byId.get('b')?.group).toBe(ROSTER_GROUP.review);
    expect(byId.get('home')).toMatchObject({ runner: true, facts: [], group: ROSTER_GROUP.quieter });
  });

  test('the text leads with nothing waiting, counts the quieter ones, and says what it could not read', () => {
    const rows = groupRoster({ infos: [info('a')], live: [], runnerSession: null, folderFacts: quiet });
    expect(rosterText({ hours: 24, rows, unread: 0 }, false).split('\n')).toEqual([
      'Nothing needs you.',
      '1 quieter session (--all lists them)',
      'Last 24 hours'
    ]);
    expect(rosterText({ hours: 24, rows, unread: 2 }, false)).toStartWith(
      'Nothing waiting in the sessions I could read.'
    );
    expect(rosterText({ hours: 24, rows, unread: 2 }, true)).toContain('claude --resume a');
  });
});

describe('what git says about a session’s folder', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
      cwd,
      encoding: 'utf8'
    });

  test('a worktree of its own reports edits, unpushed commits and a landed branch; the main checkout says nothing', () => {
    const repo = join(base, 'acme');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
    writeFileSync(join(repo, 'dirty.txt'), 'x\n');
    const feature = join(base, 'acme-feature');
    git(repo, 'worktree', 'add', '-q', '-b', 'ada/feature', feature);
    writeFileSync(join(feature, 'b.txt'), 'b\n');
    git(feature, 'add', '.');
    git(feature, 'commit', '-q', '-m', 'feature');
    writeFileSync(join(feature, 'c.txt'), 'c\n');
    const landed = join(base, 'acme-landed');
    git(repo, 'worktree', 'add', '-q', '-b', 'ada/landed', landed);
    writeFileSync(join(landed, 'd.txt'), 'd\n');
    git(landed, 'add', '.');
    git(landed, 'commit', '-q', '-m', 'landed');
    git(repo, 'merge', '-q', '--ff-only', 'ada/landed');

    const look = gitFolderFacts();
    expect(look(repo), 'its edits belong to no one session').toEqual({ worktree: null, facts: [] });
    expect(look(feature)).toEqual({ worktree: feature, facts: ['1 local edit', '1 unpushed commit'] });
    expect(look(landed).facts).toEqual(['nothing on ada/landed that main lacks']);
    expect(look(join(base, 'gone'))).toEqual({ worktree: null, facts: ['its folder is gone'] });
    expect(look(base), 'a folder outside git').toEqual({ worktree: null, facts: [] });
  });
});
