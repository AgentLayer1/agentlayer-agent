import { FILES, FOLDERS } from '@/config';
import { EMPTY_LEDGER, updateProposals } from '@/proposals/ledger';
import { addProposals } from '@/proposals/rules';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyRunEnd, EMPTY_STATE } from '@/responsibilities/rules';
import { validate } from '@/responsibilities/schema';
import { summaryLine, tasksFingerprint, tasksSection } from '@/responsibilities/tasks';

const NOW = new Date('2026-12-10T05:00:00Z');

describe('the tasks job', () => {
  test('reads the same while nothing it reads changes, and differently when a session opens or the day turns', () => {
    // The session list's own shape: id · host · age · branch · topic · latest ask.
    const a = '12345678 · claude · 1m ago · work · Task A · latest: taking task A';
    const b = '9abcdef0 · codex · 3m ago · fix · Task C · latest: on it';
    const onA = tasksFingerprint(NOW, a);
    expect(tasksFingerprint(NOW, '12345678 · claude · 4m ago · work · Task A · latest: still on it'), 'only aging and talking').toBe(onA);
    expect(tasksFingerprint(NOW, '12345678 · claude · 1m ago · work · Task B · latest: taking task B'), 'moved to other work').not.toBe(onA);
    expect(tasksFingerprint(NOW, `${a}\n${b}`), 'a session opened').not.toBe(onA);
    expect(tasksFingerprint(NOW, `${b}\n${a}`), 'the same sessions in another order').toBe(tasksFingerprint(NOW, `${a}\n${b}`));
    expect(tasksFingerprint(new Date('2026-12-11T05:00:00Z'), a), 'the day turned').not.toBe(onA);
  });

  test('is told of each task with two cards, whoever posted them, and runs again when such a pair appears', () => {
    const project = resolve(FOLDERS.PROJECTS, 'shared');
    const text = (id: string) => `---\nschema: 1\nid: ${id}\ntitle: Late reports\ntype: task\nstatus: open\npriority: P1\nproject: shared\ncreated: 2026-01-01\nupdated: 2026-01-02\n---\n\n## Description\n\nx\n`;
    const card = (source: string, title: string) => ({ source, title, trigger: 'they wrote', quote: '', detail: 'd', reach: 'r', estimate: '5m', due: '', prompt: 'p' });
    mkdirSync(resolve(project, 'tasks'), { recursive: true });
    writeFileSync(resolve(project, 'README.md'), '# Shared\n');
    ['sh-001', 'sh-002'].forEach((id) => writeFileSync(resolve(project, 'tasks', `${id}-x.md`), text(id)));
    try {
      const one = addProposals(EMPTY_LEDGER, [card('task:sh-001', 'File them'), card('task:sh-002', 'Ask Ada')], NOW, '', () => `p-${crypto.randomUUID().slice(0, 4)}`).ledger;
      updateProposals(() => ({ next: one, result: undefined }));
      const before = tasksFingerprint(NOW, '');
      expect(tasksSection(NOW, NOW.toISOString())).not.toContain('more than one card');
      const two = addProposals(one, [card('task:sh-001:brief', 'Brief Tom')], NOW, 'evening-wrap', () => 'p-new').ledger;
      updateProposals(() => ({ next: two, result: undefined }));
      const section = tasksSection(NOW, NOW.toISOString());
      expect(section).toContain('- sh-001 · Late reports');
      expect(section).toMatch(/ {2}- p-\w+ · .* · a session · File them: they wrote\n {2}- p-new · .* · evening-wrap · Brief Tom: they wrote/);
      expect(section).not.toContain('Ask Ada');
      expect(tasksFingerprint(NOW, ''), 'another job posted it, and it still counts').not.toBe(before);
      const closing = addProposals(one, [{ ...card('task:sh-002', 'Close it'), source: 'task:sh-002:done', closesTask: true }], NOW, 'evening-wrap', () => 'p-close').ledger;
      updateProposals(() => ({ next: closing, result: undefined }));
      expect(tasksSection(NOW, NOW.toISOString()), 'a card that closes the task beside one that works on it').toMatch(/- sh-002 · [\s\S]*Ask Ada[\s\S]*p-close/);
    } finally {
      rmSync(project, { recursive: true, force: true });
      rmSync(FILES.PROPOSALS, { force: true });
    }
  });

  test('writes a missing summary, rewrites one six hours old, and leaves a fresh one', () => {
    expect(summaryLine('', NOW)).toContain('missing: write it first');
    expect(summaryLine('2026-12-09T22:00:00Z', NOW)).toContain('rewrite it first');
    expect(summaryLine('2026-12-10T04:00:00Z', NOW)).toContain('leave it');
  });

  test('a run that failed forgets what it read, so the next is not skipped as unchanged; a good one keeps it', () => {
    const loaded = validate('tasks', { title: 'T', owns: 'O', status: 'active', handler: 'tasks', schedule: 'heartbeat', 'done-when': 'D' }, 'Do it.', []);
    if (loaded.kind !== 'valid') {
      throw new Error(loaded.errors.join('; '));
    }
    const read = { ...EMPTY_STATE, fingerprint: 'f-1' };
    const run = (answer: string) => applyRunEnd(read, loaded.agreement, { answer, at: NOW.toISOString(), day: '2026-12-10' }).state;
    expect(run('quiet: nothing new').fingerprint).toBe('f-1');
    expect(run('It stopped.').fingerprint).toBeUndefined();
  });
});
