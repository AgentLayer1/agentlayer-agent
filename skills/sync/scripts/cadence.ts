#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FILES, FOLDERS } from "../../../src/config";
import { cachedRoots } from "../../../src/responsibilities/load";
import { COVER } from "../../../src/responsibilities/schema";
import { coveredOnDuty, gatherCards } from "../../../src/responsibilities/status";
import { todayDate } from "../../../src/shared/date";
import { agentHomePath, isAgentHome } from "../../../src/shared/env";
import { routinesDue } from "../../helpdesk/scripts/profiles";
import { financesDue } from "../../finances/scripts/layout";
import { importedStack, injectedStack, isOverBudget } from "../../../src/shared/weight";
import { keptQuietIn, loadedDocs, qualityOf, taskIds } from "../../self-review/scripts/quality";
import { type BrainQuality, type ReviewWatermark, selfReviewDue } from "./self-review-due";

/**
 * Read-only cadence detector for sync and a bare `/goals`. Prints a JSON array of
 * the planning / review cadences that are due, each with the command that runs it.
 * Never mutates.
 *
 * Usage: bun cadence.ts
 */

const home = agentHomePath();
if (!isAgentHome(home)) {
  console.error(`not an agent home: ${home} — set AGENT_HOME`);
  process.exit(1);
}

const readJson = <T>(path: string): T | null => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
};

const cadence = readJson<Record<string, string>>(FILES.CADENCE) ?? {};
const selfReview = readJson<ReviewWatermark>(FILES.REVIEW) ?? {};

const now = new Date();
const parseDate = (value: string | undefined): Date | null =>
  value ? new Date(`${value}T00:00:00`) : null;

const calendarMonth = (date: Date): string => `${date.getFullYear()}-${date.getMonth() + 1}`;

const isoWeek = (date: Date): string => {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${week}`;
};

const quarter = (date: Date): string => `${date.getFullYear()}-Q${Math.floor(date.getMonth() / 3) + 1}`;

interface Due {
  invoke: string;
  label: string;
  lastRun: string | null;
  /** A heartbeat job on duty brings it to the operator on its own schedule: sync leaves it out, `/goals` still runs it. */
  covered?: true;
}

const bucketChanged = (last: Date | null, bucket: (date: Date) => string): boolean =>
  last === null || bucket(last) !== bucket(now);

const due: Due[] = [];

const covered = coveredOnDuty(gatherCards(await cachedRoots()));
const coverOf = (key: string): { covered?: true } => (covered.has(key) ? { covered: true } : {});

const goals = [
  { key: COVER.goalsWeek, invoke: "goals week interview", label: "Weekly goals", bucket: isoWeek },
  { key: COVER.goalsMonth, invoke: "goals month", label: "Monthly goals", bucket: calendarMonth },
  { key: "goals-year", invoke: "goals year", label: "Yearly goals (quarter)", bucket: quarter },
] as const;

due.push(
  ...goals
    .filter((goal) => bucketChanged(parseDate(cadence[goal.key]), goal.bucket))
    .map((goal) => ({ invoke: goal.invoke, label: goal.label, lastRun: cadence[goal.key] ?? null, ...coverOf(goal.key) })),
);

if (!existsSync(FILES.ROADMAP)) {
  due.push({ invoke: "roadmap", label: "North-star roadmap", lastRun: null });
}

const feedbackChangedOn = ((): string | null => {
  try {
    return todayDate(statSync(join(home, "knowledge/raw/user/feedback.md")).mtime);
  } catch {
    return null;
  }
})();
const oldestSessionDay =
  (existsSync(FOLDERS.SESSIONS) ? readdirSync(FOLDERS.SESSIONS) : [])
    .map((name) => name.match(/^(\d{4}-\d{2}-\d{2})\.md$/)?.[1])
    .filter((day): day is string => day !== undefined)
    .sort()[0] ?? null;
// The loaded files only, not the brain audit's 90 days of sessions; leads the operator kept are left out.
const brainQuality = ((): BrainQuality => {
  const found = qualityOf(loadedDocs(), taskIds(), keptQuietIn(selfReview.asked ?? {}, todayDate()));
  return {
    findings: Object.values(found).reduce((sum, rows) => sum + rows.length, 0),
    overBudget: isOverBudget(importedStack()) || isOverBudget(injectedStack())
  };
})();
const review = selfReviewDue(selfReview, todayDate(), feedbackChangedOn, oldestSessionDay, brainQuality);
if (review) due.push({ ...review, ...coverOf(COVER.selfReview) });

due.push(...financesDue(join(FOLDERS.PROJECTS, "finances"), todayDate()));

// Each routine a queue profile schedules; its newest report is the watermark.
due.push(...routinesDue(FOLDERS.PROJECTS, join(FOLDERS.REPORTS, "helpdesk"), todayDate()));

console.log(JSON.stringify(due));
