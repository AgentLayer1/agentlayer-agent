import { FOLDERS } from '@/config';
import { splitFrontmatter } from '@/knowledge/utils';
import { stampRefresh } from '@/shared/cadence';
import { DAY_MS } from '@/shared/date';
import { envWithoutSecrets } from '@/shared/env';
import { bunFlags } from '@/shared/naming';
import { runGroup } from '@/shared/process-group';
import { heldRefresh, releaseSyncLock } from '@/shared/sync-lock';
import { readTextIfExists } from '@/shared/text';
import { archiveClosed } from '@/tasks/archive';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The two ends of the heartbeat's brain refresh, each one call with nothing to choose, so an unattended run needs no
 * shell: what they run, where they write and which lock they hold is settled here, never by what the run has read.
 */

const SCRIPT_MS = 120_000;
/** How far back the sessions are caught up on when no flywheel report says where the last pass ended. */
const FIRST_CATCH_UP_DAYS = 7;

// They run outside the sandbox, where a repository's own hooks could run anything.
const NO_GIT_HOOKS = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null' };

const runScript = async (skill: string, name: string, ...args: string[]): Promise<string> => {
  const script = resolve(FOLDERS.ROOT, 'skills', skill, 'scripts', name);
  const { exitCode, stopped, stdout, stderr } = await runGroup([process.execPath, ...bunFlags(), script, ...args], {
    cwd: FOLDERS.HOME,
    env: { ...envWithoutSecrets(), ...NO_GIT_HOOKS, AGENT_HOME: FOLDERS.HOME },
    timeoutMs: SCRIPT_MS
  });
  if (stopped || exitCode !== 0) {
    throw new Error(
      stopped ? `${name} was stopped (${stopped})` : `${name}: ${stderr.trim().split('\n').at(-1) ?? 'failed'}`
    );
  }
  return stdout.trim();
};

const filesIn = (dir: string, pattern: RegExp): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => pattern.test(name))
        .map((name) => join(dir, name))
    : [];

/** When the last flywheel pass was written, by its own record; a report is often edited after. */
const lastFlywheelMs = (): number | null => {
  const written = filesIn(join(FOLDERS.REPORTS, 'briefings'), /-flywheel.*\.md$/)
    .map((path) => /^created:\s*["']?([^"'\s]+)/m.exec(splitFrontmatter(readTextIfExists(path)).frontmatter)?.[1])
    .map((created) => Date.parse(created ?? ''))
    .filter(Number.isFinite);
  return written.length > 0 ? Math.max(...written) : null;
};

/** The daily summaries written since the last flywheel pass, whatever day each covers, oldest first. */
export const summariesSinceFlywheel = (now: Date = new Date()): string[] => {
  const since = lastFlywheelMs() ?? now.getTime() - FIRST_CATCH_UP_DAYS * DAY_MS;
  return filesIn(FOLDERS.MEMORY, /^\d{4}-\d{2}-\d{2}\.md$/)
    .filter((path) => statSync(path).mtimeMs > since)
    .sort();
};

/** Takes the home's lock, saves the home as it stands, and says which daily summaries the flywheel has yet to read. */
export const startBrainRefresh = async (): Promise<object> => {
  const { lock: _lock, ...snapshot }: Record<string, unknown> = JSON.parse(
    await runScript('sync', 'snapshot-brain.ts', '--refresh')
  );
  return snapshot.status === 'SYNC_RUNNING' ? snapshot : { snapshot, summaries: summariesSinceFlywheel() };
};

type Step = 'archive' | 'finances' | 'dashboard' | 'history';

/**
 * Files closed tasks away, rebuilds the pages, saves the home's history and frees the lock. A step that fails is named
 * and the rest still run, so a broken page never costs the refresh its history or leaves the lock held.
 */
export const finishBrainRefresh = async (rebuild: () => Promise<object>): Promise<object> => {
  const token = heldRefresh();
  if (token === null) {
    throw new Error('No brain refresh is running here, so there is nothing to finish; brain_refresh_start begins one.');
  }
  const steps: readonly [Step, () => Promise<unknown>][] = [
    ['archive', async () => archiveClosed()],
    [
      'finances',
      async () =>
        existsSync(join(FOLDERS.PROJECTS, 'finances', 'entities'))
          ? runScript('finances', 'page.ts')
          : 'no finances here'
    ],
    [
      'dashboard',
      async () => {
        stampRefresh();
        return rebuild();
      }
    ],
    ['history', async () => JSON.parse(await runScript('sync', 'commit-brain.ts'))]
  ];
  const done = steps.reduce<Promise<Record<string, unknown>>>(
    async (before, [name, run]) => ({
      ...(await before),
      [name]: await run().catch((error: unknown) => ({
        failed: error instanceof Error ? error.message : String(error)
      }))
    }),
    Promise.resolve({})
  );
  return done.finally(() => releaseSyncLock(token));
};
