import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { getStatus } from '@/knowledge/compile';
import { hashBuffer } from '@/knowledge/utils';
import { NOVA } from '@/workstations/sidebar/fixture';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';
import type { WorkTask } from '@/work/model';
import { collectStatus, operatorGithubLogin } from './collect';

const withUserMd = <T>(body: string, fn: () => T): T => {
  const home = mkdtempSync(resolve(tmpdir(), 'collect-test-'));
  mkdirSync(resolve(home, RUNTIME_DIR), { recursive: true });
  writeFileSync(resolve(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
  writeFileSync(resolve(home, 'USER.md'), body);
  const priorHome = process.env.AGENT_HOME;
  process.env.AGENT_HOME = home;
  try {
    return fn();
  } finally {
    process.env.AGENT_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  }
};

describe('operatorGithubLogin', () => {
  test('a note after the login is not part of it', () => {
    const md = "- **GitHub login:** octo-cat (the PR playbooks use it to tell my PRs from teammates')\n";
    expect(withUserMd(md, operatorGithubLogin)).toBe('octo-cat');
  });

  test('backticks and a leading @ are dropped', () => {
    expect(withUserMd('- **GitHub login:** `@octo-cat`\n', operatorGithubLogin)).toBe('octo-cat');
  });

  test('no field reads as empty', () => {
    expect(withUserMd('# About Ada\n', operatorGithubLogin)).toBe('');
  });
});

const task = (id: string, status: string, priority: string, due: string, updated: string): WorkTask => ({
  id,
  title: id,
  project: 'acme',
  status,
  priority,
  due,
  horizon: '',
  updated,
  closed: '',
  assignee: [],
  dependsOn: [],
  blockedBy: '',
  issue: '',
  comments: 0,
  archived: false,
  path: join('projects', 'acme', 'tasks', `${id}.md`)
});

test('the dashboard lists tasks by priority, then due date, then the most recently updated', async () => {
  const snapshot = await collectStatus({
    ...NOVA,
    tasks: [
      task('ac-001', 'active', 'P2', '', '2026-11-01'),
      task('ac-002', 'active', 'P1', '', '2026-11-02'),
      task('ac-003', 'active', 'P1', '', '2026-11-09'),
      task('ac-004', 'active', 'P1', '2099-12-01', '2026-10-01'),
      task('ac-005', 'open', 'P3', '2026-01-01', '2026-10-01'),
      task('ac-006', 'open', 'P1', '2026-02-01', '2026-10-01')
    ]
  });
  const ids = (tasks: { id: string }[]) => tasks.map((item) => item.id);
  expect(ids(snapshot.tasks.activeList)).toEqual(['ac-004', 'ac-003', 'ac-002', 'ac-001']);
  expect(ids(snapshot.tasks.overdueList)).toEqual(['ac-006', 'ac-005']);
});

test('a session day waits for its compile when it holds a session the compiler has not read', async () => {
  const home = mkdtempSync(resolve(tmpdir(), 'collect-compile-'));
  const write = (rel: string, content: string): void => {
    mkdirSync(resolve(home, rel, '..'), { recursive: true });
    writeFileSync(resolve(home, rel), content);
  };
  write(`${RUNTIME_DIR}/${HOME_MARKER_FILES[0]}`, JSON.stringify({ plugin: pluginName() }));
  write(`${RUNTIME_DIR}/cache/roots.json`, JSON.stringify({ at: Date.now(), plugins: [] }));
  const session = '### Session (09:00) [s1]\n\n**User:** hi\n';
  const compiled = { bytes: session.length, prefix_hash: hashBuffer(session) };
  const days = {
    '2026-12-01.md': session,
    '2026-12-02.md': `${session}\n### Session (10:00) [s2]\n`,
    '2026-12-03.md': session,
    '2026-12-04.md': `${session}\n\n`,
    '2026-12-05.md': '# 2026-12-05\n'
  };
  Object.entries(days).forEach(([name, body]) => write(`knowledge/raw/sessions/${name}`, body));
  const ingested = { '2026-12-01.md': compiled, '2026-12-02.md': compiled, '2026-12-04.md': compiled, feedback: {} };
  write(`${RUNTIME_DIR}/knowledge.json`, JSON.stringify({ ingested }));
  const priorHome = process.env.AGENT_HOME;
  process.env.AGENT_HOME = home;
  try {
    expect((await collectStatus(NOVA)).compile).toMatchObject({ sessionFiles: 5, ingested: 3, pending: 2 });
    expect((await getStatus()).pending.sessions).toBe(2);
    symlinkSync(resolve(home, 'gone'), resolve(home, 'knowledge/raw/sessions/2026-12-06.md'));
    expect((await collectStatus(NOVA)).compile, 'one that can’t be read').toMatchObject({ sessionFiles: 6, pending: 3 });
  } finally {
    process.env.AGENT_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

test("a job's run reports reach the dashboard by their path in the reports folder", async () => {
  const home = mkdtempSync(resolve(tmpdir(), 'collect-reports-'));
  const write = (rel: string, content: string): void => {
    mkdirSync(resolve(home, rel, '..'), { recursive: true });
    writeFileSync(resolve(home, rel), content);
  };
  write(`${RUNTIME_DIR}/${HOME_MARKER_FILES[0]}`, JSON.stringify({ plugin: pluginName() }));
  write(`${RUNTIME_DIR}/cache/roots.json`, JSON.stringify({ at: Date.now(), plugins: [] }));
  write('extensions/responsibilities/pr-replies.md', '---\ntitle: PR replies\nowns: replies\nstatus: active\nschedule: every 2h\nreview: 2099-01-10\ndone-when: done\n---\nReply.\n');
  const record = { at: '2026-12-10T04:00:00Z', outcome: 'changed', line: 'replied', report: 'responsibilities/2026-12-10-pr-replies.md' };
  write(`${RUNTIME_DIR}/ledger/jobs.json`, JSON.stringify({ day: { day: '', runs: 0, notifications: 0 }, jobs: { 'pr-replies': { state: 'idle', runsToday: 0, history: [record] } } }));
  const priorHome = process.env.AGENT_HOME;
  process.env.AGENT_HOME = home;
  try {
    const snapshot = await collectStatus(NOVA);
    const card = snapshot.responsibilities.find((item) => item.name === 'pr-replies');
    expect(card?.history[0]?.report).toBe(resolve(FOLDERS.REPORTS, 'responsibilities/2026-12-10-pr-replies.md'));
  } finally {
    process.env.AGENT_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
