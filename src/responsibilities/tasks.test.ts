import { describe, expect, test } from 'bun:test';
import { applyRunEnd, EMPTY_STATE } from '@/responsibilities/rules';
import { validate } from '@/responsibilities/schema';
import { summaryLine, tasksFingerprint } from '@/responsibilities/tasks';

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
