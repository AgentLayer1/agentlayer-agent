import { briefCalendar } from '@/calendar/view';
import { FOLDERS } from '@/config';
import { readProposalLedger } from '@/proposals/ledger';
import { draftedLately, expiredLately } from '@/proposals/rules';
import { nowTime, shiftDate, todayDate } from '@/shared/date';
import { log } from '@/shared/log';
import { bunFlags } from '@/shared/naming';
import { listMarkdown } from '@/shared/text';
import { TASK_REF } from '@/tasks/prefix';
import { readTasks } from '@/work/build';
import type { WorkTask } from '@/work/model';
import { isClosed } from '@/work/views';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { hijriDate } from '../../mods/commands/today';

const TAX_BUDGET_MS = 20_000;
// Before 3am a wrap still closes the day before, sync's own day boundary.
const DAY_STARTS_AT = '03:00';
// A task due this soon is named again, heard or not.
const DUE_AGAIN_DAYS = 2;

export const BRIEFS = ['morning', 'evening'] as const;
type Brief = (typeof BRIEFS)[number];

const TAX_POSITIONS = z.array(
  z.object({
    name: z.string(),
    known: z.boolean(),
    owedNow: z.number().nullable(),
    monthlyTax: z.number().nullable()
  })
);
type TaxPosition = z.infer<typeof TAX_POSITIONS>[number];

export interface BriefFacts {
  /** The day the brief is about, YYYY-MM-DD in the home's timezone. */
  readonly day: string;
  /** That day in the Umm al-Qura calendar, for an operator who keeps it. */
  readonly hijri: string;
  /** What the operator has on: that day for a morning brief, the day after it for a wrap. Null when it isn't known. */
  readonly calendar: string | null;
  /** Each entity's tax position; null when the home has none, or it couldn't be read (`taxProblem`). */
  readonly tax: readonly TaxPosition[] | null;
  readonly taxProblem?: string;
  /** Tasks the last brief of this kind named that haven't changed since, aren't due in two days and block no other. */
  readonly heard: readonly string[];
  /** Cards that left the inbox unanswered in the last day. */
  readonly expired: readonly string[];
  /** What the agent's own jobs drafted or looked up in the last day without being asked. */
  readonly doneAlone: readonly string[];
}

// The day a brief written on `date` at `time` (HH:MM) is about: that day, or for a wrap before 3am, the day before.
const dayAbout = (brief: Brief, date: string, time: string): string =>
  brief === 'evening' && time < DAY_STARTS_AT ? shiftDate(date, -1) : date;

/** The day a brief written now is about. */
export const briefDay = (brief: Brief, now: Date): string => dayAbout(brief, todayDate(now), nowTime(now));

interface LastBrief {
  /** The day it was written, which for a late wrap is the day after the one it is about. */
  readonly date: string;
  readonly text: string;
}

const lastBrief = (brief: Brief, day: string): LastBrief | null => {
  const named = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})-(\\d{2})(\\d{2})-${brief}\\.md$`);
  const [newest] = ['briefings', 'responsibilities']
    .map((category) => resolve(FOLDERS.REPORTS, category))
    .flatMap((dir) =>
      listMarkdown(dir).flatMap((name) => {
        const [, date = '', hour, minute] = named.exec(name) ?? [];
        return date && dayAbout(brief, date, `${hour}:${minute}`) < day ? [{ date, name, path: resolve(dir, name) }] : [];
      })
    )
    .toSorted((a, b) => b.name.localeCompare(a.name));
  return newest ? { date: newest.date, text: readFileSync(newest.path, 'utf-8') } : null;
};

/**
 * The open tasks `last` named that the operator needn't hear about again: unchanged since, not due within two days of
 * `day`, and blocking no other open task. A task changed on the day `last` was written counts as changed, since its file
 * keeps only the day.
 */
export const heardSince = (tasks: readonly WorkTask[], last: LastBrief, day: string): string[] => {
  const open = tasks.filter((task) => !isClosed(task.status));
  const blocking = new Set(open.flatMap((task) => task.dependsOn));
  const named = new Set(last.text.match(new RegExp(`\\b${TASK_REF}\\b`, 'g')) ?? []);
  return open
    .filter(
      (task) =>
        named.has(task.id) &&
        task.updated !== '' &&
        task.updated < last.date &&
        !blocking.has(task.id) &&
        !(task.due !== '' && task.due <= shiftDate(day, DUE_AGAIN_DAYS))
    )
    .map(({ id }) => id);
};

const taxOf = async (day: string): Promise<Pick<BriefFacts, 'tax' | 'taxProblem'>> => {
  const dir = resolve(FOLDERS.PROJECTS, 'finances');
  if (!existsSync(resolve(dir, 'entities'))) {
    return { tax: null };
  }
  const script = resolve(FOLDERS.ROOT, 'skills', 'finances', 'scripts', 'calendar.ts');
  try {
    const run = Bun.spawn([process.execPath, ...bunFlags(), script, 'liability', '--dir', dir, '--today', day], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: TAX_BUDGET_MS
    });
    const [out, problem, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    if (code !== 0) {
      throw new Error(problem.split('\n').find((line) => /error/i.test(line))?.trim() || `the tax script ended with ${code}`);
    }
    return { tax: TAX_POSITIONS.parse(JSON.parse(out)) };
  } catch (error) {
    const taxProblem = error instanceof Error ? error.message : String(error);
    log.warn(`[briefing] the tax position wasn't read: ${taxProblem}`);
    return { tax: null, taxProblem };
  }
};

/** What a brief can't work out for itself: the dates, what's on, the tax owed, what the operator already heard, what expired. */
export const briefFacts = async (brief: Brief, now: Date): Promise<BriefFacts> => {
  const day = briefDay(brief, now);
  const last = lastBrief(brief, day);
  return {
    day,
    hijri: hijriDate(Date.parse(`${day}T12:00:00Z`), 'UTC'),
    calendar: briefCalendar(brief === 'evening' ? shiftDate(day, 1) : day, now),
    ...(await taxOf(day)),
    heard: last ? heardSince(readTasks().tasks, last, day) : [],
    expired: expiredLately(readProposalLedger(), now),
    doneAlone: draftedLately(readProposalLedger(), now)
  };
};
