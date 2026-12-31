/**
 * run_upgrade — generic executor for versioned upgrade migrations.
 *
 * Heavy, one-time HOME migrations ship as `skills/upgrade/scripts/<version>.ts`,
 * named for the release that introduced them. The `/agentlayer:upgrade` skill
 * delegates each `script:` action in the CHANGELOG to this tool. Like
 * `setup_worktree`, it runs OUTSIDE the Bash command sandbox, so a migration can
 * write the deny-gated data-dir `secrets/`, read `settings.local.json`, and
 * read-verify the result — none of which a sandboxed Bash script could do.
 *
 * The tool is GENERIC: it carries no per-version logic. It validates the version,
 * resolves the script by name, spawns it with bun, and returns its JSON report.
 * New migrations are a new script file + one CHANGELOG line — no change here.
 *
 * `install: true` runs `bun install` from the same seat, because a sandboxed shell can't write
 * bun's cache, and `baseline: true` the reconcile every home gets, because it can't write `.claude/`.
 * `leftovers` lists or clears what earlier releases left; only the upgrade asks for it.
 */
import { FOLDERS, PLUGIN_NAME } from '@/config';
import { clearLeftovers, findLeftovers, type Clearing, type Leftovers } from '@/home/leftovers';
import { callSignal } from '@/shared/call-signal';
import { bunFlags } from '@/shared/naming';
import { runGroup } from '@/shared/process-group';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SCRIPT_TIMEOUT_MS = 120_000;
const INSTALL_TIMEOUT_MS = 600_000;
const OUTPUT_TAIL = 2000;

const realpathOrNull = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * This server's own root, or a sibling version folder in a marketplace cache, where an update
 * lands while the server still runs from the previous version; null for anything else.
 */
export const installRoot = (requested: string, serverRoot: string): string | null => {
  const target = realpathOrNull(requested);
  const own = realpathOrNull(serverRoot);
  if (!target || !own) return null;
  if (target === own) return target;
  const siblingVersion =
    dirname(target) === dirname(own) &&
    SEMVER_RE.test(basename(target)) &&
    SEMVER_RE.test(basename(own)) &&
    existsSync(join(target, 'package.json'));
  return siblingVersion ? target : null;
};

interface InstallResult {
  ok: boolean;
  dir: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  message: string;
}

/**
 * Uses the bun running this server. Async, so the server keeps answering while the
 * postinstall downloads Chromium.
 */
export const installDeps = async (dir: string, signal?: AbortSignal): Promise<InstallResult> => {
  const result = await runGroup([process.execPath, 'install'], { cwd: dir, timeoutMs: INSTALL_TIMEOUT_MS, signal });
  const ok = result.exitCode === 0 && !result.stopped;
  return {
    ok,
    dir,
    exitCode: result.exitCode ?? -1,
    stdout: result.stdout.slice(-OUTPUT_TAIL),
    stderr: result.stderr.slice(-OUTPUT_TAIL),
    message:
      result.stopped === 'timeout'
        ? `bun install timed out after ${INSTALL_TIMEOUT_MS / 60_000} minutes.`
        : result.stopped === 'cancel'
          ? 'bun install was cancelled.'
          : ok
            ? 'bun install completed.'
            : `bun install failed (exit ${result.exitCode}).`
  };
};

/**
 * Resolve a version to `<PLUGIN_ROOT>/skills/upgrade/scripts/<version>.ts`, or null
 * when the version is malformed (the semver allowlist rejects path traversal — a bare
 * `MAJOR.MINOR.PATCH` can't contain `/` or `..`). Existence is the caller's concern:
 * an absent file is a legitimate "already applied / pruned" state, not a bad input.
 */
function resolveUpgradeScript(version: string): string | null {
  if (!SEMVER_RE.test(version)) return null;
  return resolve(FOLDERS.ROOT, 'skills', 'upgrade', 'scripts', `${version}.ts`);
}

interface RunResult {
  ok: boolean;
  found: boolean;
  /** The migration's; the baseline has none. */
  version?: string;
  exitCode?: number;
  report?: unknown;
  stdout?: string;
  stderr?: string;
  message: string;
}

type LeftoversResult = { ok: boolean } & (Leftovers | Clearing);

/** Parse the migration's JSON report — the last non-empty stdout line. */
function parseReport(stdout: string): unknown {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return undefined;
  try {
    return JSON.parse(last);
  } catch {
    return undefined;
  }
}

/** Run one of the plugin's scripts against the current home, outside the Bash sandbox, and return its report. */
const runScript = async (label: string, command: string[]): Promise<RunResult> => {
  const proc = await runGroup([process.execPath, ...bunFlags(), ...command], {
    cwd: FOLDERS.HOME,
    env: { ...process.env, AGENT_HOME: FOLDERS.HOME },
    // No cancel: a run stopped halfway leaves the home half-changed.
    timeoutMs: SCRIPT_TIMEOUT_MS
  });

  const stdout = proc.stdout;
  const stderr = proc.stderr.slice(-OUTPUT_TAIL);
  const exitCode = proc.exitCode ?? -1;
  const ok = exitCode === 0 && !proc.stopped;
  const report = parseReport(stdout);
  return {
    ok,
    found: true,
    exitCode,
    // The report is the output; the text is for a script that printed none.
    ...(report === undefined ? { stdout: stdout.slice(-OUTPUT_TAIL) } : { report }),
    stderr,
    message: ok
      ? `${label} completed.`
      : proc.stopped
        ? `${label} timed out after ${SCRIPT_TIMEOUT_MS / 1_000} s.`
        : `${label} failed (exit ${exitCode}).`
  };
};

export const runMigration = async (scriptPath: string, version: string): Promise<RunResult> => ({
  ...(await runScript(`Migration ${version}`, [scriptPath])),
  version
});

const BASELINE_SCRIPT = resolve(FOLDERS.ROOT, 'skills', 'init', 'scripts', 'home-baseline.ts');

export const tools: ToolDef[] = [
  defineTool({
    name: 'run_upgrade',
    description: `Run the versioned upgrade migration at skills/upgrade/scripts/<version>.ts, outside the Bash sandbox (so it can touch deny-gated paths). Called by /${PLUGIN_NAME}:upgrade for each \`script:\` action in the CHANGELOG. Generic — no per-version logic. Returns the script's JSON report; a missing script means already-applied/pruned (found:false), not an error. With install:true and pluginRoot instead of a version, runs the \`deps:\` action: bun install in that plugin root, also outside the sandbox (up to 10 minutes while Chromium downloads). pluginRoot must be this server's root or a sibling version folder of it in a marketplace cache. With baseline:true, reconciles this home with the settings every home carries: writes what its .claude/settings.json, status line and .gitignore lack, after a backup, changing nothing the operator set; init and every upgrade call it, and a second call writes nothing. With leftovers:'list', names the files earlier releases left in .state/ that nothing reads and this home's backups past the newest ten, changing nothing; with leftovers:'clear', deletes them for good and names what went. Only the upgrade clears, once the operator has said yes to the list.`,
    inputSchema: {
      version: z
        .string()
        .optional()
        .describe('Semver MAJOR.MINOR.PATCH of the migration to run (resolves skills/upgrade/scripts/<version>.ts).'),
      install: z
        .boolean()
        .optional()
        .describe("true runs bun install in pluginRoot instead of a migration. Never with version."),
      baseline: z
        .boolean()
        .optional()
        .describe('true reconciles this home with the baseline instead of running a migration. Never with version or install.'),
      leftovers: z
        .enum(['list', 'clear'])
        .optional()
        .describe("'list' names what earlier releases left in this home; 'clear' deletes it. Never with version, install or baseline."),
      pluginRoot: z
        .string()
        .optional()
        .describe(
          'Required with install: the plugin root the upgrade skill loaded from ($PLUGIN_ROOT), which after a marketplace update can be a newer version folder than the one this server runs from.'
        )
    },
    handler: async ({ version, install, baseline, leftovers, pluginRoot }): Promise<RunResult | InstallResult | LeftoversResult> => {
      const refusal: RunResult = {
        ok: false,
        found: false,
        version,
        message: "Pass exactly one of version, install: true with pluginRoot, baseline: true, or leftovers: 'list' | 'clear'."
      };
      if ([version !== undefined, install, baseline, leftovers].filter(Boolean).length > 1) {
        return refusal;
      }
      if (leftovers === 'list') {
        return { ok: true, ...findLeftovers(FOLDERS.HOME) };
      }
      if (leftovers === 'clear') {
        const cleared = clearLeftovers(FOLDERS.HOME);
        return { ok: cleared.failed.length === 0, ...cleared };
      }
      if (baseline) {
        return runScript('The baseline', [BASELINE_SCRIPT, '--home', FOLDERS.HOME, '--write']);
      }
      if (install) {
        const root = pluginRoot === undefined ? null : installRoot(pluginRoot, FOLDERS.ROOT);
        if (!root) {
          return {
            ok: false,
            dir: pluginRoot ?? '',
            exitCode: -1,
            stdout: '',
            stderr: '',
            message: `Install refused: pluginRoot must be this server's plugin root (${FOLDERS.ROOT}) or a sibling version folder of it.`
          };
        }
        return installDeps(root, callSignal());
      }
      if (version === undefined) {
        return refusal;
      }
      const scriptPath = resolveUpgradeScript(version);
      if (!scriptPath) {
        return {
          ok: false,
          found: false,
          version,
          message: `Invalid version "${version}" — expected MAJOR.MINOR.PATCH.`
        };
      }
      if (!existsSync(scriptPath)) {
        return {
          ok: true,
          found: false,
          version,
          message: `No migration script for ${version} (already applied or pruned) — skipped.`
        };
      }

      return runMigration(scriptPath, version);
    }
  })
];
