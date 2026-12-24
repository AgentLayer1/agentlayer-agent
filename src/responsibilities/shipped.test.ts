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
});
