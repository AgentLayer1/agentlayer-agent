/**
 * setup_worktree — MCP wrapper around the shared `setupWorktree` (see @/worktree/setup).
 *
 * The MCP server runs outside the Bash command sandbox, so `git worktree add` here can write
 * the main repo's `.git/config` and the checked-out config files (`.vscode/settings.json`,
 * `.mcp.json`) that the seatbelt denies when git runs under the Bash tool. The skill decides
 * WHICH repo (it knows the operator's layout) and passes the main checkout path; this tool
 * does the mechanical create + bootstrap. The same logic backs the CLI's `worktree` command.
 */
import { callSignal } from '@/shared/call-signal';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { installDependencies } from '@/worktree/install';
import { listWorktrees, removeWorktree, setupWorktree } from '@/worktree/setup';
import { WORKSTATIONS } from '@/workstations/registry';
import { z } from 'zod';

const workstationDirs = (): string[] => WORKSTATIONS.flatMap((station) => station.localDirs ?? []);

export const tools: ToolDef[] = [
  defineTool({
    name: 'setup_worktree',
    description:
      'Create a sibling git worktree and bootstrap it (copy gitignored local files → install deps, sandboxed on macOS as install_dependencies → build), running outside the Bash sandbox so git can write .git/config and checked-out config files. Pin the repo first, then pass the absolute path to its MAIN checkout. Returns the worktree path, branch, copied files, and per-step output. Read-only against the source checkout.',
    inputSchema: {
      repoPath: z
        .string()
        .describe(
          'Absolute path to the MAIN checkout of the repo the worktree is for (the skill resolves which repo).'
        ),
      branch: z
        .string()
        .describe(
          'Branch name — pass a short, descriptive name WITHOUT a type prefix (no "feat/", "chore/", "test/"). It is always namespaced under the operator (e.g. "my-thing" → "alex/my-thing"); a name already under that namespace is kept as-is. Created with -b; if it already exists, it is checked out instead. With existing, the exact name is checked out.'
        ),
      existing: z
        .boolean()
        .optional()
        .describe(
          "Check out this exact, existing branch (a pull request's head), here or only on origin, instead of starting a namespaced new one. A local copy that only trails origin is brought level first; one that went its own way, like a checkout already holding the branch that isn't clean and level with origin, is left as it is and the call fails. Fails when no such branch exists."
        ),
      baseBranch: z
        .string()
        .optional()
        .describe(
          'Explicit branch/ref to start the new branch from (e.g. "main"). Overrides auto-detection (dev → develop → main → master → current HEAD). Must resolve in the repo.'
        ),
      slug: z
        .string()
        .optional()
        .describe("Folder suffix for the worktree dir (<repo>-<slug>). Defaults to the branch's last path segment."),
      extraInstalls: z
        .array(z.string())
        .optional()
        .describe(
          'Relative subdirs with their own lockfile to `install` after the main bootstrap (e.g. ["packages/standalone-cli"]). Must be relative, no "..".'
        ),
      build: z
        .boolean()
        .optional()
        .describe(
          "Run the repo's first build script after the install (default true). It runs outside any sandbox, so a teammate's pull request is set up without it."
        )
    },
    handler: async (args) => setupWorktree({ ...args, localDirs: workstationDirs(), signal: callSignal() })
  }),
  defineTool({
    name: 'install_dependencies',
    description:
      "Install a checkout's dependencies with its own package manager (pnpm, bun, npm or yarn) after a dependency change, such as a base merged into a pull request's branch: the operator's checkout or a worktree, theirs or a teammate's. On macOS it runs in a sandbox that writes only the checkout and the package manager's store and caches, reaches any host on port 443, reads everything but the known credential stores and secret files (SSH, cloud and registry credentials, keychains, .env, keys), and gets from the environment only what finds the tools, the registry and a proxy, never an exported token; off macOS it runs unconfined and says so (`confined: false`). Asks every time. Returns the output's tail and which lockfiles the install changed.",
    askOnly: true,
    inputSchema: {
      checkout: z.string().describe('Absolute path to the checkout, or to a package with its own lockfile inside one.')
    },
    handler: async ({ checkout }) => installDependencies({ checkout, signal: callSignal() })
  }),
  defineTool({
    name: 'list_worktrees',
    description:
      "Audit every registered worktree of a repo — the accumulated-worktrees triage tool. Read-only: touches nothing. For each worktree returns the branch, dirty file count, unpushed commit count, ahead/behind vs the base ref (origin/<base> when it exists), merge state, last-commit age in days, and a verdict: `deletable` (content already in the base via merge, squash/rebase merge, or no unique commits — note a squash-merged branch's RAW commits aren't on any remote, so remove_worktree will still ask for `force`), `uncommitted` / `unpushed` (the same gates that would block remove_worktree), `pushed-unmerged` (safe on a remote, likely in review), `missing` (registered but gone from disk — `git worktree prune` clears it), `base` (a worktree on dev/develop/main/master — never removable), or `main`. Use before proposing removals; staleness is the operator's call from `lastCommitDays`.",
    inputSchema: {
      repoPath: z.string().describe('Absolute path to the repo — the main checkout or any of its worktrees.')
    },
    handler: async (args) => listWorktrees(args)
  }),
  defineTool({
    name: 'remove_worktree',
    description:
      "Tear down a git worktree safely, running outside the Bash sandbox so `git worktree remove` can write the main repo's .git/config. Throws on a worktree checked out on dev, develop, main or master — those are never removed. Refuses outright if the worktree has UNCOMMITTED changes (returns status `blocked-uncommitted` — tell the operator to commit first; `force` does NOT override this). If the branch has commits on no remote and no local base branch (dev, develop, main, master) it returns `blocked-unpushed` unless `force` is set — surface that and ask the operator to confirm before re-calling with force. A branch already fast-forwarded or merged into a local base branch is removable without force. Pass `dryRun: true` first as a pre-check: it returns the same statuses (`removable` when the gates pass) WITHOUT touching anything, so the skill can unwire the VS Code workspace only once removal is guaranteed to proceed. Never passes `git worktree remove --force` — if git refuses (dirty/locked) or a leftover can't be deleted, it returns `status: 'failed'` (nothing force-removed). Runs the repo's `clean` script (e.g. `pnpm run clean`) before removal when present. Leaves the branch intact unless `deleteBranch` is set. Returns { status, removed, branch, branchDeleted, uncommitted, unpushed, cleaned, steps }.",
    inputSchema: {
      worktreePath: z
        .string()
        .describe('Absolute path to the worktree to remove (never the main checkout or a base-branch worktree).'),
      deleteBranch: z
        .boolean()
        .optional()
        .describe(
          "Also delete the worktree's branch after removal. Off by default — only set it when the operator explicitly asks to delete the branch too."
        ),
      force: z
        .boolean()
        .optional()
        .describe(
          'Proceed when the branch has commits on no remote and no local base branch (the operator confirmed "yes, remove it anyway"). Never overrides uncommitted changes.'
        ),
      dryRun: z
        .boolean()
        .optional()
        .describe(
          'Pre-check only: report the status (`removable` / `blocked-*`) without running the clean script, removing the worktree, or deleting the branch. Use it before unwiring the VS Code workspace.'
        ),
      clean: z
        .boolean()
        .optional()
        .describe(
          "Run the worktree's own `clean` script before removing it (default true). It runs outside any sandbox, so a teammate's pull request is removed without it."
        )
    },
    handler: async (args) => removeWorktree({ ...args, signal: callSignal() })
  })
];
