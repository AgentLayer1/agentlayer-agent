import { FOLDERS } from '@/config';
import { nextDue } from '@/responsibilities/schedule';
import { EMPTY_STATE, mayRun } from '@/responsibilities/rules';
import { everyMinutes, LAYER, ON_HEARTBEAT, readLayerFile, validate, type Agreement } from '@/responsibilities/schema';
import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const SHIPPED = resolve(FOLDERS.ROOT, 'responsibilities');
const TZ = 'Asia/Kuala_Lumpur';

const agreementOf = (name: string): Agreement => {
  const layer = readLayerFile(resolve(SHIPPED, `${name}.md`), LAYER.builtin);
  const loaded = validate(name, { ...layer.fields, status: 'pilot' }, layer.body, []);
  if (loaded.kind !== 'valid') {
    throw new Error(`${name}: ${loaded.errors.join('; ')}`);
  }
  return loaded.agreement;
};

const names = readdirSync(SHIPPED).map((file) => basename(file, '.md'));

describe('shipped responsibilities', () => {
  test('one that runs once a day by its cron may still run after a late catch-up spent a run', () => {
    const daily = names
      .map(agreementOf)
      .filter(({ schedule }) => schedule !== '' && schedule !== ON_HEARTBEAT && everyMinutes(schedule) === null);
    expect(daily.length).toBeGreaterThan(0);
    expect(daily.filter(({ runsPerDay }) => runsPerDay < 2).map(({ name }) => name)).toEqual([]);
  });

  test('an evening wrap that ran just after midnight runs at 19:00 the same day', () => {
    const wrap = agreementOf('evening-wrap');
    const late = { ...EMPTY_STATE, lastRunAt: '2026-12-14T16:02:00Z', day: '2026-12-15', runsToday: 1 };
    const due = nextDue(wrap.schedule, late, new Date('2026-12-15T11:00:00Z'), TZ);
    expect(due?.toISOString()).toBe('2026-12-15T11:00:00.000Z');
    expect(mayRun(wrap, late, 0, 40, '2026-12-15')).toEqual({ ok: true });
  });

  test('a missed morning brief is let go by evening, and a missed wrap by 3am, when it would close the wrong day', () => {
    const runsAt = (name: string, now: string): boolean => {
      const { schedule, catchUpMinutes } = agreementOf(name);
      const anchor = { lastRunAt: '2026-12-10T00:00:00Z', catchUpMinutes };
      return (nextDue(schedule, anchor, new Date(now), TZ)?.getTime() ?? Infinity) <= Date.parse(now);
    };
    expect(['2026-12-15T17:00:00+08:00', '2026-12-15T23:30:00+08:00'].map((now) => runsAt('morning-brief', now))).toEqual([true, false]);
    expect(['2026-12-16T02:30:00+08:00', '2026-12-16T07:30:00+08:00'].map((now) => runsAt('evening-wrap', now))).toEqual([true, false]);
  });

  test('the job that drafts can read, look things up and write drafts, and reach nothing else', () => {
    const prep = agreementOf('prep');
    expect([prep.commands, prep.writes, prep.on]).toEqual([[], ['reports/drafts'], ['job:tasks:changed', 'job:morning-brief:changed']]);
    expect([...prep.tools].sort()).toEqual(['Glob', 'Grep', 'Read', 'Write', 'calendar', 'gsc_query', 'proposal_add', 'task_get', 'task_query', 'web_search']);
  });

  test("each start on another job's end names a job that ships", () => {
    const named = names.flatMap((name) => agreementOf(name).on).flatMap((kind) => /^job:([a-z0-9-]+):/.exec(kind)?.[1] ?? []);
    expect(named.filter((name) => !names.includes(name))).toEqual([]);
  });
});
