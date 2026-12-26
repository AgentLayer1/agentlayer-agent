#!/usr/bin/env bun
/**
 * Upgrade migration for v1.3.0: a home's browser flows move from `scripts/browser/` to `extensions/flows/`, beside
 * its skill extensions, so a home and a team plugin keep what extends the agent in the same place.
 *
 * Every file moves, each flow's `.env` included, which is why this runs through `run_upgrade` rather than the
 * sandboxed shell. A file whose target already holds the same bytes is dropped; one whose target differs stays where
 * it is and is reported. The emptied `scripts/browser/` is removed; the rest of `scripts/` is untouched.
 *
 * Run by the upgrade skill via `run_upgrade`. Idempotent: a home without `scripts/browser/` is left as it is.
 * Contract: prints a single-line JSON report as its LAST stdout line; exits non-zero on failure.
 */
import { mkdirSync, renameSync, rmSync } from '../../../src/shared/home-files';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const VERSION = '1.3.0';
const HOME = resolve(process.env.AGENT_HOME?.trim() || process.cwd());
const FROM = join(HOME, 'scripts', 'browser');
const TO = join(HOME, 'extensions', 'flows');

interface Report {
  moved: string[];
  conflicts: string[];
}

const filesUnder = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .map((rel) => join(dir, rel))
        .filter((path) => statSync(path).isFile())
    : [];

const removeEmptyDirs = (dir: string): void => {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return;
  }
  readdirSync(dir).forEach((name) => removeEmptyDirs(join(dir, name)));
  if (readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true });
  }
};

const moveFile = (source: string, report: Report): void => {
  const target = join(TO, relative(FROM, source));
  if (existsSync(target)) {
    if (readFileSync(source).equals(readFileSync(target))) {
      rmSync(source);
    } else {
      report.conflicts.push(relative(HOME, source));
    }
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  renameSync(source, target);
  report.moved.push(`${relative(HOME, source)} → ${relative(HOME, target)}`);
};

const migrate = (): Report => {
  const report: Report = { moved: [], conflicts: [] };
  filesUnder(FROM).forEach((source) => moveFile(source, report));
  removeEmptyDirs(FROM);
  return report;
};

try {
  const report = migrate();
  process.stdout.write(JSON.stringify({ ok: true, version: VERSION, home: HOME, ...report }) + '\n');
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stdout.write(JSON.stringify({ ok: false, version: VERSION, error: message }) + '\n');
  process.exit(1);
}
