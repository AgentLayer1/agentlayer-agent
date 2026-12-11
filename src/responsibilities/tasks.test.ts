import { describe, expect, test } from 'bun:test';
import { applyRunEnd, EMPTY_STATE } from '@/responsibilities/rules';
import { validate } from '@/responsibilities/schema';
import { summaryLine, tasksFingerprint } from '@/responsibilities/tasks';

const NOW = new Date('2026-12-10T05:00:00Z');

describe('the tasks job', () => {
  test('reads the same while nothing it reads changes, and differently when a session opens or the day turns', () => {
    const first = tasksFingerprint(NOW, 'a1 · 5m · main · the tax reply');
    expect(tasksFingerprint(NOW, 'a1 · 9m · main · the tax reply'), 'a session only aging').toBe(first);
    expect(tasksFingerprint(NOW, 'a1 · 5m · main\nb2 · 1m · fix')).not.toBe(first);
    expect(tasksFingerprint(NOW, 'b2 · 1m · fix\na1 · 5m · main'), 'the same sessions in another order').toBe(tasksFingerprint(NOW, 'a1 · 5m · main\nb2 · 1m · fix'));
    expect(tasksFingerprint(new Date('2026-12-11T05:00:00Z'), 'a1 · 5m · main · the tax reply')).not.toBe(first);
    // The session list's own shape: id · host · age · branch · topic · latest ask.
    const onA = tasksFingerprint(NOW, '12345678 · claude · 1m ago · work · Task A · latest: taking task A');
    expect(tasksFingerprint(NOW, '12345678 · claude · 4m ago · work · Task A · latest: still on it'), 'only aging and talking').toBe(onA);
    expect(tasksFingerprint(NOW, '12345678 · claude · 1m ago · work · Task B · latest: taking task B'), 'moved to other work').not.toBe(onA);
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
