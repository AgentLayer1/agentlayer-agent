/**
 * The home's own tools: `ping` (is this a home), `home_history` (an MCP wrapper around
 * @/home/history) and `codex_setup` (the home's Codex wiring). The last two run outside the
 * Bash sandbox, which refuses to create `.git` at the working-directory root and, in a Codex
 * session, keeps the workspace's `.codex/` read-only. `home_history` writes the home's
 * `settings.local.json` grants itself so the merge is deterministic; the `history` skill owns
 * the conversation. The Codex generator lives at `skills/init/scripts/codex-setup.ts`, and init
 * and upgrade delegate to `codex_setup` for that reason. `wiring_write` is how Antigravity and Codex
 * write the home's wiring, which their file tools and sandbox refuse.
 */
import { FOLDERS, PLUGIN_VERSION, TIMEZONE, isInitialized } from '@/config';
import { SETUP_ANSWERS, SETUP_ANSWERS_FLAG, WIRING, WIRING_WRITE, WIRING_WRITE_FLAG, wiringTarget } from '@/hooks/policy';
import { historyStatus, restorePointer, setupHistory } from '@/home/history';
import { SERVES_FROM_ROOTS } from '@/home/roots';
import { saveSetupAnswers, type SavedAnswers } from '@/home/setup-answers';
import { operatorCodexDir } from '@/hosts/plugin-roots';
import { host } from '@/hosts/registry';
import { envWithoutSecrets } from '@/shared/env';
import { valueAt } from '@/shared/json-block';
import { bunFlags } from '@/shared/naming';
import { resolvedPath } from '@/shared/paths';
import { startable } from '@/shared/programs';
import { runGroup } from '@/shared/process-group';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { writeFileAtomic } from '@/shared/utils';
import { copyFetched, lacksCopy, wiringRoot, type CopyResult } from '@/upgrade/plugin-copy';
import { checkRegistration } from '@/upgrade/registration';
import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { z } from 'zod';

const SCRIPT_TIMEOUT_MS = 60_000;

interface WiringWrite {
  path: string;
  bytes: number;
  created: boolean;
}

/**
 * Writes one file of the home's wiring, which Antigravity's file tools and sandbox refuse; its policy hook asks the
 * operator before every call.
 */
export const writeWiring = (path: string, content: string): WiringWrite => {
  const target = wiringTarget(path, FOLDERS.HOME);
  if (target === null) {
    throw new Error(`${path} isn't part of the home's wiring (${WIRING.join(', ')}), the only files this tool writes.`);
  }
  if (target.endsWith('.json')) {
    try {
      JSON.parse(content);
    } catch (err) {
      throw new Error(
        `${path} would not be valid JSON (${err instanceof Error ? err.message : String(err)}); nothing was written.`
      );
    }
  }
  const created = !existsSync(target);
  writeFileAtomic(target, content);
  return { path: relative(resolvedPath(FOLDERS.HOME), target), bytes: Buffer.byteLength(content), created };
};

interface RefreshStep {
  command: string;
  /** `skipped` once an earlier step failed. */
  status: 'ok' | 'failed' | 'skipped';
  output: string;
}

interface SetupResult {
  ok: boolean;
  exitCode: number;
  report?: unknown;
  stderr?: string;
  message: string;
  /** The commands that bring Codex's copy of the plugin current, in order, each with how it went. */
  copyRefresh?: RefreshStep[];
  failedCopy?: CopyResult;
}

/** A copy carries the plugin's dependencies, so a step gets minutes; three and the wiring fit Codex's 600-second call. */
const REFRESH_STEP_TIMEOUT_MS = 150_000;

/**
 * Codex runs the skills from its own copy of the plugin, which it never refreshes, so a stale one is replaced the way
 * the registration check names: removed and added again. A step that fails stops the rest, and the result names it.
 */
const refreshCodexCopy = async (codexDir: string): Promise<RefreshStep[]> => {
  const steps = checkRegistration({
    home: FOLDERS.HOME,
    pluginRoot: wiringRoot(FOLDERS.ROOT, codexDir),
    codexDir,
    isCodexNext: true
  })
    .findings.filter((finding) => finding.host === 'codex' && finding.kind === 'stale-copy')
    .flatMap(({ steps: each = [] }) => each);
  // Named, since an agent's own account holds links to the operator's Codex settings, which Codex would write over there.
  const env = { ...envWithoutSecrets(), CODEX_HOME: codexDir };
  return steps.reduce<Promise<RefreshStep[]>>(async (done, step) => {
    const ran = await done;
    const command = step.join(' ');
    if (ran.some((each) => each.status !== 'ok')) {
      return [...ran, { command, status: 'skipped', output: '' }];
    }
    return runGroup(startable(step), { cwd: FOLDERS.HOME, timeoutMs: REFRESH_STEP_TIMEOUT_MS, env }).then(
      (proc): RefreshStep[] => [
        ...ran,
        {
          command,
          status: !proc.stopped && proc.exitCode === 0 ? 'ok' : 'failed',
          output: proc.stopped
            ? `stopped (${proc.stopped}) after ${Math.round(proc.seconds)} s`
            : (proc.stderr || proc.stdout).trim().slice(-500)
        }
      ],
      (err: unknown): RefreshStep[] => [
        ...ran,
        { command, status: 'failed', output: err instanceof Error ? err.message : String(err) }
      ]
    );
  }, Promise.resolve([]));
};

const refreshMessage = (steps: RefreshStep[]): string => {
  if (steps.length === 0) {
    return '';
  }
  const left = steps.filter((step) => step.status !== 'ok').map((step) => `\`${step.command}\``);
  return left.length === 0
    ? " Codex's copy of the plugin was refreshed."
    : ` Refreshing Codex's copy of the plugin stopped; run ${left.join(', then ')} yourself, or Codex sessions read old skills (or none, after a remove).`;
};

const runCodexSetup = async (codexDir: string): Promise<SetupResult> => {
  // The script of the version the wiring will name, which writes what that version reads.
  const root = wiringRoot(FOLDERS.ROOT, codexDir);
  const script = resolve(root, 'skills', 'init', 'scripts', 'codex-setup.ts');
  const proc = await runGroup(
    [
      process.execPath,
      ...bunFlags(),
      script,
      '--home',
      FOLDERS.HOME,
      '--plugin-root',
      root,
      '--write'
    ],
    {
      cwd: FOLDERS.HOME,
      // No cancel: the generator writes several files, and stopped halfway it would leave them out of step.
      timeoutMs: SCRIPT_TIMEOUT_MS
    }
  );
  const exitCode = proc.stopped ? -1 : (proc.exitCode ?? -1);
  const stdout = proc.stdout.trim();
  let report: unknown;
  try {
    report = stdout ? JSON.parse(stdout.split('\n').at(-1) ?? '') : undefined;
  } catch {
    report = undefined;
  }
  const restore = valueAt(report, 'restore');
  return {
    ok: exitCode === 0,
    exitCode,
    report,
    stderr: proc.stderr.slice(-2000),
    message:
      exitCode === 0
        ? `Codex wiring written.${typeof restore === 'string' ? ` Give the operator this line for their own terminal (Git Bash on Windows), which puts the old files back: ${restore}` : ''}`
        : proc.stopped
          ? `Codex wiring timed out after ${SCRIPT_TIMEOUT_MS / 1_000} s and may be half-written; run codex_setup again, or put the files back from the newest codex-… folder in .state/updates.`
          : `Codex wiring failed (exit ${exitCode}); stderr says why, and how to put the files back if any had changed.`
  };
};

interface CopiesRefreshed {
  readonly copyRefresh?: RefreshStep[];
  /** The one copy agents run from, when it couldn't be brought current. */
  readonly failedCopy?: CopyResult;
  readonly message: string;
}

const refreshCopies = async (codexDir: string): Promise<CopiesRefreshed> => {
  try {
    const copyRefresh = await refreshCodexCopy(codexDir);
    const fixed = await copyFetched(FOLDERS.ROOT, { codexDir });
    return {
      message: `${refreshMessage(copyRefresh)}${fixed && (fixed.changed || !fixed.ok) ? ` The plugin copy every agent runs: ${fixed.message}` : ''}`,
      ...(copyRefresh.length > 0 ? { copyRefresh } : {}),
      ...(fixed && !fixed.ok ? { failedCopy: fixed } : {})
    };
  } catch (err) {
    return {
      message: ` Codex's copy of the plugin was not checked: ${err instanceof Error ? err.message : String(err)}.`
    };
  }
};

/** The wiring, after the copies of the plugin it may name are brought current when asked, which can take minutes. */
const setupAndRefresh = async (refreshPluginCopy: boolean): Promise<SetupResult> => {
  const codexDir = operatorCodexDir();
  if (!refreshPluginCopy) {
    return runCodexSetup(codexDir);
  }
  const { message, ...refreshed } = await refreshCopies(codexDir);
  // However that came about, the wiring would name a folder the next update deletes.
  if (lacksCopy(codexDir)) {
    const why = message || ' Codex has the plugin turned on and has not fetched it yet: start Codex once, then try again.';
    return { ok: false, exitCode: -1, ...refreshed, message: `Nothing was written.${why}` };
  }
  const setup = await runCodexSetup(codexDir);
  return { ...setup, ...refreshed, message: `${setup.message}${message}` };
};

export const tools: ToolDef[] = [
  defineTool({
    name: 'ping',
    description:
      'Health check — returns server status, the plugin version this server process loaded, and resolved paths.',
    inputSchema: {},
    // `ok` reports whether the resolved path is actually this agent's home,
    // which is what decides if every other tool will run. A hardcoded `true`
    // made the one diagnostic that exists to catch a misresolved home the one
    // thing that couldn't.
    handler: async () => ({
      ok: isInitialized(),
      // The version in memory, not on disk: after a code update the two differ until the
      // host restarts, and callers that spawn plugin scripts need to know which they have.
      version: PLUGIN_VERSION,
      time: new Date().toISOString(),
      timezone: TIMEZONE,
      paths: {
        home: FOLDERS.HOME,
        knowledge: FOLDERS.KNOWLEDGE,
        projects: FOLDERS.PROJECTS,
        data: FOLDERS.DATA
      }
    })
  }),
  defineTool({
    name: 'home_history',
    description:
      "Version history for this agent home. `status` reports on/off, where it's kept, the last snapshot, and, for a synced home, the local folder setup will use; its only write puts back a .git link a synced folder deleted (`restored`). `setup` turns it on (in place, or kept outside a cloud-synced folder with its path and sandbox grants recorded in .claude/settings.local.json) and makes the first snapshot; idempotent. When it records new grants on a home wired for Codex, it regenerates the Codex wiring too and returns that report as `codex`. A home whose version history is set up some other way is left alone. Runs outside the Bash sandbox.",
    inputSchema: {
      action: z.enum(['status', 'setup']),
      name: z.string().optional().describe("setup: the operator's name, used only when this machine has no git identity."),
      startOver: z
        .boolean()
        .optional()
        .describe('setup: when the saved history is gone (history-missing), start a new one; only after the operator agreed.')
    },
    handler: async ({ action, name, startOver }) => {
      if (action === 'setup') {
        const result = setupHistory(FOLDERS.HOME, { name, startOver });
        const wired = host('codex').usedBy(FOLDERS.HOME);
        // Codex derives its writable roots from the grants setup just wrote, so a stale profile can't reach the history folder.
        return { ...result, codexWired: wired, ...(wired && result.settingsChanged ? { codex: await runCodexSetup(operatorCodexDir()) } : {}) };
      }
      const restored = restorePointer(FOLDERS.HOME);
      return { ...historyStatus(FOLDERS.HOME), restored, codexWired: host('codex').usedBy(FOLDERS.HOME) };
    }
  }),
  defineTool({
    name: 'codex_setup',
    description:
      "Generate or regenerate this home's Codex wiring (.codex/hooks.json, the MCP registration and permission profile in .codex/config.toml, .codex/rules/agentlayer.rules, and the plugin's agents in .codex/agents/) from the plugin checkout, the home's Claude settings, and the pack servers in its .mcp.json (the Xcode pack's xcode). Runs outside the Bash sandbox, which is what lets it write .codex/ from a Codex session. Codex itself is asked to accept the new config before anything is written (a note says so when it couldn't be), and the files replaced are copied first (restore is the line that puts them back). Called by init, upgrade, and the pack walks; returns the generator's report, whose hooks.changed means the operator must re-trust the hook entries in /hooks. With refreshPluginCopy, which the upgrade sets, it first brings Codex's own copy of the plugin current when it is stale (codex plugin remove, then add), listing each step in copyRefresh, and the one copy agents run from where Codex has the plugin from a marketplace, which the wiring then names.",
    inputSchema: {
      refreshPluginCopy: z
        .boolean()
        .optional()
        .describe(
          "Also refresh Codex's copy of the plugin when it is stale; can take minutes. Init and the upgrade set it."
        )
    },
    handler: async ({ refreshPluginCopy }): Promise<SetupResult> => setupAndRefresh(refreshPluginCopy === true)
  }),
  // Only where the host asks before every call: Antigravity, whose server alone learns its home from roots, and a Codex
  // home whose registration carries the prompt. Claude Code's own file tools ask, so there it would be a way around that.
  ...(SERVES_FROM_ROOTS || process.argv.includes(WIRING_WRITE_FLAG)
    ? [
        defineTool({
          name: WIRING_WRITE,
          description:
            "Write one file of this home's wiring (anything under .claude/, .codex/ or .agents/, or .mcp.json) with its whole new content. The host's file tools and sandbox refuse those files, so init, upgrade and the pack walks write them through this tool, and the host asks the operator before every call. Read the file first and pass all of it, changed; a .json file must parse. Refuses any other path.",
          inputSchema: {
            path: z.string().min(1).describe('The file, relative to the home, e.g. .claude/settings.json'),
            content: z.string().describe("The file's whole new content")
          },
          handler: async ({ path, content }): Promise<WiringWrite> => writeWiring(path, content)
        })
      ]
    : []),
  // Codex alone: Antigravity writes each file through the tool above, and Claude Code's own file tools ask.
  ...(process.argv.includes(SETUP_ANSWERS_FLAG)
    ? [
        defineTool({
          name: SETUP_ANSWERS,
          description:
            "Saves the first setup's answers in this home's settings, in one call: the timezone, the code folder and its grant, plus .claude/CLAUDE.md and the language rules where there are none. Keeps everything else those files hold. Only init calls it, once the operator has answered; the host shows them these values and asks. With no code folder given, the one saved before stays as it was. Returns { written, grants, removed }: the folder outside the home the agent may now write, and any it could write until now.",
          inputSchema: {
            agent_name: z.string().min(1).describe("The agent's name, from Step 1b"),
            home_timezone: z.string().min(1).describe('An IANA zone, e.g. Asia/Kuala_Lumpur'),
            code_path: z.string().optional().describe('The absolute path of their main code repository; leave out when they gave none'),
            writable_folder: z
              .string()
              .optional()
              .describe(
                'The folder the agent may write for code: code_path, or the folder it sits in, for the repositories and worktrees beside it. Left out, code_path alone'
              )
          },
          handler: async ({ agent_name, home_timezone, code_path, writable_folder }): Promise<SavedAnswers> =>
            saveSetupAnswers({
              agentName: agent_name,
              homeTimezone: home_timezone,
              codePath: code_path,
              writableFolder: writable_folder
            })
        })
      ]
    : [])
];
