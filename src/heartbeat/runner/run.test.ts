import { FILES, FOLDERS } from '@/config';
import type { Seen } from '@/heartbeat/decide';
import { codexHost } from '@/hosts/adapters/codex/host';
import type { EngineEnd, EngineRun } from '@/hosts/contract';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RunnerLock } from '../../../mods/heartbeat/contract';
import type { Answer, Run } from '../../../mods/types';
import { dropLock, holdsLock } from './lock';
import { openRunner, type Runner, type RunnerDeps } from './run';

const MINUTE = 60_000;
const START = Date.parse('2027-01-04T09:00:00Z');
let time = START;
const now = (): number => time;

const lockOf = (token: string, beatAt = time): RunnerLock => ({
  token,
  session: token,
  title: `Nova · ${token}`,
  since: new Date(START).toISOString(),
  beatAt: new Date(beatAt).toISOString(),
  every: 55
});
const put = (lock: RunnerLock): void => {
  mkdirSync(dirname(FILES.RUNNER), { recursive: true });
  writeFileSync(FILES.RUNNER, JSON.stringify(lock));
};
const standing = (): RunnerLock => JSON.parse(readFileSync(FILES.RUNNER, 'utf-8'));

const runOf = (id: string, runner: string): Run => ({
  id,
  job: 'tidy',
  kind: 'agent',
  deadlineAt: new Date(START + 60 * MINUTE).toISOString(),
  runner,
  agent: { type: 'agentlayer:resp-tidy' },
  prompt: 'Tidy.',
  policy: { tools: [], shell: 'none', commands: [], writes: [], answersDialogs: true }
});

/** A runner whose ticks are scripted and whose jobs end when told. */
const open = (answers: ((seen: Seen) => Partial<Answer> | null)[] = [], more: Partial<RunnerDeps> = {}) => {
  const seen: Seen[] = [];
  const jobs = new Map<string, { end: (how: EngineEnd) => void; stopped: string[] }>();
  const tick = async (saw: Seen): Promise<Answer | null> => {
    seen.push(saw);
    const next = answers.shift();
    const said = next ? next(saw) : {};
    return said && { runner: true, runs: [], nextAt: new Date(time + 5 * MINUTE).toISOString(), revision: 1, ...said };
  };
  const start = (run: Run): EngineRun => {
    const { promise: ended, resolve: end } = Promise.withResolvers<EngineEnd>();
    const stopped: string[] = [];
    jobs.set(run.id, { end, stopped });
    return {
      ended,
      stop: (reason) => {
        stopped.push(reason);
        end({ reason, answer: '' });
      }
    };
  };
  const runner = openRunner({ host: codexHost, id: 'mac-1', every: 55, now, tick, start, ...more });
  return { runner, seen, jobs };
};
const opened = (runner: Runner | { taken: string }): Runner => {
  if ('taken' in runner) {
    throw new Error(runner.taken);
  }
  return runner;
};
const after = async (runner: Runner, minutes = 1) => {
  time += minutes * MINUTE;
  return runner.pulse();
};

beforeEach(() => {
  time = START;
});
afterEach(() => {
  rmSync(FILES.RUNNER, { force: true });
  rmSync(FOLDERS.INBOX, { recursive: true, force: true });
});

describe('the lock', () => {
  test('a free heartbeat is taken under a token that starts with the id it was given', () => {
    opened(open().runner);
    expect(standing()).toMatchObject({ session: 'mac-1', every: 55, beatAt: new Date(START).toISOString() });
    expect(standing().token).toStartWith('mac-1@');
  });

  test('a live runner keeps it, a stopped one or an unreadable lock gives way', () => {
    put(lockOf('other'));
    expect(open().runner).toMatchObject({ taken: expect.stringContaining('Nova · other') });
    expect(standing().token).toBe('other');
    put(lockOf('other', time - 4 * MINUTE));
    opened(open().runner);
    expect(standing().token).toStartWith('mac-1@');
    writeFileSync(FILES.RUNNER, '{');
    opened(open().runner);
    expect(standing().token).toStartWith('mac-1@');
  });

  test('two that start at once leave one runner', () => {
    const both = [open().runner, open([], { id: 'mac-2' }).runner];
    expect(both.filter((runner) => 'taken' in runner)).toHaveLength(1);
  });

  test('one gone stale in a sleep is renewed while it is still ours, and never once it is not', () => {
    opened(open().runner);
    const { token } = standing();
    time += 10 * MINUTE;
    expect(holdsLock(token, now)).toBe(true);
    expect(standing().beatAt).toBe(new Date(time).toISOString());
    put(lockOf('other'));
    expect(holdsLock(token, now)).toBe(false);
    dropLock(token);
    expect(standing().token).toBe('other');
  });
});

describe('the runner', () => {
  test('starts what the tick hands it once, tells the next tick, and records its end', async () => {
    const hand = ({ token }: Seen): Partial<Answer> => ({ runs: [runOf('tidy-1', token)] });
    const { runner, seen, jobs } = open([hand, hand, hand]);
    const live = opened(runner);
    await live.pulse();
    await after(live);
    expect(jobs.size).toBe(1);
    expect(seen[1]).toMatchObject({
      agents: ['tidy-1'],
      attached: [{ runId: 'tidy-1', agentId: 'tidy-1' }],
      ended: []
    });
    await after(live);
    expect(seen, 'nothing new, so no tick').toHaveLength(2);

    const ended = live.nextEnd();
    jobs.get('tidy-1')?.end({ reason: 'answer', answer: 'quiet: nothing' });
    await ended;
    await live.pulse();
    expect(seen[2]).toMatchObject({
      agents: [],
      ended: [{ agentId: 'tidy-1', reason: 'answer', answer: 'quiet: nothing' }]
    });
  });

  test('says each job’s start, its end as recorded, and what comes next once', async () => {
    const said: string[] = [];
    const view = (recent: object[]): void => {
      mkdirSync(dirname(FILES.HEARTBEAT_VIEW), { recursive: true });
      const next = [{ job: 'morning-brief', at: new Date(START + 24 * 60 * MINUTE).toISOString() }];
      const standing = { 'needs-you': [], on: [], off: [] };
      const rest = { v: 1, tickedAt: new Date(time).toISOString(), revision: 1, runner: null, running: [], waiting: [] };
      writeFileSync(FILES.HEARTBEAT_VIEW, JSON.stringify({ ...rest, next, today: {}, jobs: standing, recent, inbox: {} }));
    };
    const hand = ({ token }: Seen): Partial<Answer> => ({ runs: [runOf('tidy-1', token)] });
    const done = (): Partial<Answer> => {
      view([{ job: 'tidy', at: '', outcome: 'changed', line: 'Tidied\u001b[2J two\nnotes' }]);
      return {};
    };
    try {
      view([]);
      const { runner, jobs } = open([() => ({}), hand, done], { say: (line) => said.push(line) });
      const live = opened(runner);
      await live.pulse();
      await after(live, 6);
      jobs.get('tidy-1')?.end({ reason: 'answer', answer: 'changed: Tidied' });
      await Bun.sleep(0);
      await after(live);
      await after(live, 6);
    } finally {
      rmSync(FILES.HEARTBEAT_VIEW, { force: true });
    }
    expect(said.map((line) => line.replace(/\d\d:\d\d/, 'HH:MM'))).toEqual([
      'Next: morning-brief tomorrow HH:MM',
      'HH:MM  tidy started',
      'HH:MM  tidy done: Tidied [2J two notes',
      'Next: morning-brief tomorrow HH:MM'
    ]);
  });

  test('an end waits for a tick that took it', async () => {
    const { runner, seen, jobs } = open([({ token }) => ({ runs: [runOf('tidy-1', token)] }), () => null]);
    const live = opened(runner);
    await live.pulse();
    jobs.get('tidy-1')?.end({ reason: 'answer', answer: 'quiet: nothing' });
    await Bun.sleep(0);
    await after(live);
    await after(live);
    expect(seen.map(({ ended }) => ended?.length)).toEqual([0, 1, 1]);
  });

  test('stops a job the tick no longer holds, and starts none that is another runner’s', async () => {
    const { runner, jobs } = open([
      ({ token }) => ({ runs: [runOf('tidy-1', token), runOf('tidy-2', 'other@1')] }),
      () => ({ runs: [] })
    ]);
    const live = opened(runner);
    await live.pulse();
    expect([...jobs.keys()]).toEqual(['tidy-1']);
    await after(live);
    expect(jobs.get('tidy-1')?.stopped).toEqual(['dropped']);
  });

  test('after a sleep it says so, and starts nothing until a tick that knew', async () => {
    const { runner, seen } = open();
    const live = opened(runner);
    await live.pulse();
    await after(live, 30);
    expect(seen.at(-1)).toMatchObject({ slept: true });
    await after(live, 1);
    await after(live, 1);
    expect(seen.at(-1)?.slept).toBe(true);
    expect(seen).toHaveLength(2);
  });

  test('a lock that became another’s ends its jobs and leaves that lock alone', async () => {
    const { runner, jobs } = open([({ token }) => ({ runs: [runOf('tidy-1', token)] })]);
    const live = opened(runner);
    await live.pulse();
    put(lockOf('other'));
    expect(await after(live)).toBe('lost');
    expect(jobs.get('tidy-1')?.stopped).toEqual(['lost']);
    await live.leave(false);
    expect(standing().token).toBe('other');
  });

  test('a takeover while the tick runs starts nothing', async () => {
    const { runner, jobs } = open([
      ({ token }) => {
        put(lockOf('other'));
        return { runs: [runOf('tidy-1', token)] };
      }
    ]);
    await opened(runner).pulse();
    expect(jobs.size).toBe(0);
  });

  test('a slow tick never holds the beat back', async () => {
    const { promise: slow, resolve: done } = Promise.withResolvers<null>();
    const { runner } = open([], { tick: () => slow });
    const live = opened(runner);
    const first = live.pulse();
    expect(await after(live, 1)).toBe('on');
    expect(standing().beatAt).toBe(new Date(time).toISOString());
    done(null);
    await first;
  });

  test('an event in the inbox is news', async () => {
    const { runner, seen } = open();
    const live = opened(runner);
    await live.pulse();
    await after(live);
    expect(seen).toHaveLength(1);
    mkdirSync(FOLDERS.INBOX, { recursive: true });
    writeFileSync(join(FOLDERS.INBOX, 'e.json'), '{}');
    await after(live);
    expect(seen).toHaveLength(2);
  });

  test('a tick that breaks is tried again, and never keeps the lock from being let go', async () => {
    let asked = 0;
    const { runner } = open([], {
      tick: () => {
        asked += 1;
        throw new Error('settings.json is not valid JSON');
      }
    });
    const live = opened(runner);
    await live.pulse().catch(() => undefined);
    await after(live).catch(() => undefined);
    expect(asked).toBe(2);
    await live.leave(true).catch(() => undefined);
    expect(existsSync(FILES.RUNNER)).toBe(false);
  });

  test('turned off, it ends its jobs, tells the last tick, then lets the lock go', async () => {
    const { runner, seen, jobs } = open([({ token }) => ({ runs: [runOf('tidy-1', token)] })]);
    const live = opened(runner);
    await live.pulse();
    await live.leave(true);
    expect(jobs.get('tidy-1')?.stopped).toEqual(['off']);
    expect(seen.at(-1)).toMatchObject({ off: true, agents: [], ended: [{ agentId: 'tidy-1', reason: 'off' }] });
    expect(existsSync(FILES.RUNNER)).toBe(false);
  });

  test.each(['ends when told', 'never ends'])('a tick that hangs and %s holds up turning it off for seconds', async (how) => {
    const hangs: RunnerDeps['tick'] = (_seen, stop) => {
      const { promise, resolve } = Promise.withResolvers<null>();
      if (how === 'ends when told') {
        stop.addEventListener('abort', () => resolve(null));
      }
      return promise;
    };
    const live = opened(open([], { tick: hangs }).runner);
    void live.pulse();
    const began = performance.now();
    await live.leave(true);
    expect(performance.now() - began, 'inside what the Mac app waits').toBeLessThan(9_800);
    expect(existsSync(FILES.RUNNER)).toBe(false);
  }, 12_000);
});
