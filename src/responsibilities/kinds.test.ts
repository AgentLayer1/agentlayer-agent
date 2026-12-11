import { describe, expect, test } from 'bun:test';
import { HANDLER } from '@/responsibilities/schema';
import { KINDS, kindOf, REPORTS, RUN_NOW } from './kinds';

describe('the kinds table', () => {
  test('a job with no handler is an agent job: queued, counted, always reporting, reviewed, run on request', () => {
    expect(kindOf({})).toEqual({
      kind: 'agent',
      builtIn: false,
      postsCard: false,
      needsRunner: true,
      queued: true,
      countsTowardHomeCap: true,
      reports: REPORTS.always,
      needsReview: true,
      skipsPilot: false,
      onHeartbeat: false,
      readsTasks: false,
      needsNotes: false,
      runNow: RUN_NOW.request
    });
  });

  test('tasks runs an agent on the heartbeat, reads the task board, and reports only when alarming', () => {
    expect(kindOf({ handler: HANDLER.tasks })).toEqual({
      kind: 'tasks',
      builtIn: true,
      postsCard: false,
      needsRunner: true,
      queued: false,
      countsTowardHomeCap: false,
      reports: REPORTS.alarming,
      needsReview: false,
      skipsPilot: false,
      onHeartbeat: true,
      readsTasks: true,
      needsNotes: false,
      runNow: RUN_NOW.onWake
    });
  });

  test('scout runs an agent beside the brain, only while notes are on', () => {
    expect(kindOf({ handler: HANDLER.scout })).toEqual({
      kind: 'scout',
      builtIn: true,
      postsCard: false,
      needsRunner: true,
      queued: false,
      countsTowardHomeCap: false,
      reports: REPORTS.alarming,
      needsReview: false,
      skipsPilot: false,
      onHeartbeat: true,
      readsTasks: false,
      needsNotes: true,
      runNow: RUN_NOW.withBrain
    });
  });

  test('card posts its card on its own clock, with no agent and no pilot', () => {
    expect(kindOf({ handler: HANDLER.card })).toEqual({
      kind: 'card',
      builtIn: true,
      postsCard: true,
      needsRunner: false,
      queued: false,
      countsTowardHomeCap: false,
      reports: REPORTS.alarming,
      needsReview: false,
      skipsPilot: true,
      onHeartbeat: false,
      readsTasks: false,
      needsNotes: false,
      runNow: RUN_NOW.ownClock
    });
  });

  test('every handler a file may name has its own row, and the built-in brain has one no file names', () => {
    expect(Object.values(HANDLER).map((handler) => kindOf({ handler }).kind)).toEqual(Object.values(HANDLER));
    expect(Object.keys(KINDS).sort()).toEqual(['agent', 'brain', ...Object.values(HANDLER)].sort());
  });

  test('only a card job runs without a runner', () => {
    expect(Object.values(KINDS).filter((row) => !row.needsRunner).map((row) => row.kind)).toEqual(['card']);
  });
});
