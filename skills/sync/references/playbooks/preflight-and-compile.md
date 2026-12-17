# Preflight and compile (before step 0, steps 0–4)

## Before step 0: save the home as it stands

Take the home's sync lock, then commit whatever the home already holds, before anything in this run writes to it:

```bash
bun "<plugin root>/skills/sync/scripts/snapshot-brain.ts"
```

**The lock comes first.** Only one sync or brain refresh runs in a home at a time, since two would compile the same sessions into memory twice. When another run holds the lock, the script commits nothing and returns `{ "status": "SYNC_RUNNING", "holder": { kind, startedAt, lastProgressAt, freesAt } }`: stop the whole sync before any step writes, and ask the operator in one `AskUserQuestion`, "A <holder.kind, `refresh` read as the heartbeat's brain refresh> has been running since <startedAt as HH:MM> (last progress <lastProgressAt as HH:MM>)", with **Wait for it** (recommended) and **Take over: it was stopped**. Wait ends the sync with that one line; the lock frees itself at `freesAt` if the run never finishes. Take over reruns the script with `--take-over` and the sync goes on. Under no other answer is `--take-over` passed.

Otherwise the result carries `lock`, the token step 12 hands back. The snapshot itself is step 12's committer making one commit, `Sync: save the home before the run`: the same guards, the same JSON, read into the `💾 Brain` line. It is the point to go back to if the run damages the brain. A skipped or blocked snapshot is a note on that line, never a stopped sync.

## 0. Refresh the code checkouts

Fast-forward the default branches of every repo the agent grounds against, so the rest of the run — and the operator's next question about how something works — reads current code instead of whatever was on disk the last time someone thought to pull. This is the whole reason a non-technical operator never has to learn git: sync is the one command, and code freshness rides along with it. Engineers get it too, so `main` isn't three weeks stale in a checkout they only use for reference.

```
mcp__plugin_agentlayer_agent__github_fast_forward
```

No arguments: repos default to `AGENT_CODE_PATH` plus `AGENT_GIT_REPOS`. Both are optional — many operators run the agent with no codebase at all, and the tool then reports an empty list, which reads as `💻 Code — none configured` and is skipped silently. It returns per-repo and per-branch status; read them into the `💻 Code` line.

**Why an MCP tool and not Bash here.** The Claude Code seatbelt gives non-proxied clients no DNS at all, so a `git fetch` over an SSH remote dies at hostname resolution — under a sandboxed session the Bash version of this step was a guaranteed no-op for any repo with a `git@github.com:` remote, which is most of them. The MCP server runs outside that sandbox, the same reason the rest of the `github_*` family lives there. It authenticates with the repo owner's fine-grained read-only PAT (`GITHUB_TOKEN_<OWNER>`, else `GITHUB_TOKEN`) over HTTPS rather than the operator's SSH key: a scoped, rotatable, fetch-only credential instead of one that can also push and force-push everywhere. The checkout's own remote is left exactly as it is, so the operator's pushes keep using their key.

Branches are picked by **slot** — the first local match of `main` / `master`, and the first of `develop` / `dev` — so a vestigial `master` sitting beside a live `main` is never touched.

Why each guard is there — this step touches the operator's working repos, so it stays strictly forward-only. **This must stay safe for an engineer running many simultaneous branches and worktrees**, so the guarantees below were verified empirically against git 2.50, not assumed, and are pinned by the guard-matrix tests in `src/github/reads.test.ts`:

- **Exactly one authenticated network call per repo**, and it can only ever use the scoped PAT — the operator's keychain credential is never consulted, and a rejected token fails in about a second rather than hanging on a prompt. Every branch update after that fetch is local and needs no credential at all. (Mechanics live in the `CREDENTIAL_ARGS` docstring; they're maintainer detail, not something to restate in the report.)
- **Nothing is ever checked out, stashed, or committed.** The step runs exactly three verb families — `fetch`, `merge --ff-only`, and read-only queries (`rev-parse`, `show-ref`, `status`, `rev-list`). There is no `checkout`, `stash`, `reset`, `rebase`, `clean`, or `commit` anywhere in it, so the operator's current branch and working tree cannot be switched or swept out from under them.
- **A branch checked out in a linked worktree is refused by git itself.** `fetch . refs/remotes/origin/<br>:refs/heads/<br>` fails with `refusing to fetch into branch '<br>' checked out at '<path>'` (exit 128) — verified with a branch live in a sibling worktree holding uncommitted work: the ref didn't move, the worktree's HEAD didn't move, and the uncommitted file survived intact. The refusal lives in git's ref-update path, so it holds for a local fetch exactly as it does for a network one. Report it as `CLAIMED_BY_WORKTREE` — it means "someone's working on it," not "it's broken," so it must not be conflated with a real divergence.
- **Only branches that already exist locally.** `show-ref` gates every update on both `refs/heads/<br>` and `refs/remotes/origin/<br>`, so sync never conjures a `develop` an operator doesn't track. A fresh clone has just `main`, which is exactly what a non-technical operator needs.
- **Fast-forward or nothing.** The local `fetch` rejects a non-fast-forward ref update (exit 1, verified against a genuinely diverged branch), and the checked-out branch uses `merge --ff-only`. Local commits are never rewritten or discarded.
- **A dirty tree is never touched.** If the checked-out default branch has uncommitted work, report `SKIPPED_DIRTY` and move on. `status --porcelain` counts untracked files as dirty, which is deliberately conservative. Other branches still fast-forward, because a ref update on a branch that isn't checked out anywhere cannot alter any working tree.
- **Mid-rebase, mid-merge and detached HEAD are safe.** During a rebase git still reports the branch as checked out and refuses the ref update (verified — the in-progress rebase survived untouched). In a plain detached HEAD (bisect, `checkout <sha>`) the ref update *does* succeed, which is harmless: HEAD is a raw commit, so moving a branch pointer changes no file, no index, and no HEAD.
- **`--prune` only removes remote-tracking refs.** Local branches whose upstream disappeared are left alone (verified) — pruning `origin/feature` never deletes `feature`.
- **A failed fetch is not a failed sync.** No pack, no grant, no network — report it and continue. Code freshness is a convenience here, not a precondition for the knowledge chain.

Report the outcome in the `💻 Code` line of the output block. `UPDATED` collapses to a count (`main +12`); a run that's entirely `CURRENT` collapses to a single "all current" line. `AHEAD` means the branch has unpushed local commits and origin has nothing new — informational, not a problem, and emphatically not a divergence. `NOT_FAST_FORWARD` and `SKIPPED_DIRTY` are worth surfacing (that branch is now knowingly behind); `CLAIMED_BY_WORKTREE` is normal on a multi-worktree machine and should read as informational, not as a problem. Never "fix" a diverged, dirty, or worktree-held branch — surface it and let the operator decide.

`NOT_CONFIGURED` on every repo, with no GitHub token at all, means the GitHub pack isn't set up in this home: the tool reports it instead of failing, nothing was touched, and the right line is one neutral clause — `💻 Code — skipped (GitHub pack not configured)` — plus `/agentlayer:configure-skills` if the operator wants it on. `NOT_CONFIGURED` on one repo among synced ones means that repo's owner has no token: name the key its `detail` gives (`GITHUB_TOKEN_<OWNER>`) in the `💻 Code` line. Never dress either up as a problem; the rest of the chain is unaffected.

`FETCH_FAILED` carries a `reason`, and the three cases need different words. `NO_ACCESS` means the token authenticated but isn't authorized for that repo — it needs `Contents: Read`, and for an org repo an admin has to approve it; say that plainly instead of implying the repo is broken. `AUTH` is narrower: GitHub rejected the credential itself (expired, revoked, malformed), so the fix is re-minting, not re-scoping. `NETWORK` is just no egress. `TOKEN_UNREADABLE` means the owner's token is kept in the secret store and couldn't be read (its `detail` names the key and why): say so, and suggest `keys list` in a terminal to check it, never that the token is missing. `NO_ACCESS` covers three observed shapes — `403` for a PAT the org hasn't approved, `403` for an approved PAT missing `Contents: Read`, and `404 Repository not found` for a repo the token can't see, since GitHub hides private-repo existence. The code alone doesn't separate the two `403`s, but one probe does: a pending token can only read *public* resources, so if `github_pr_list` returns private PRs the token is already approved and the missing grant is `Contents: Read`. Run that check before naming a cause.

## 1. Compile pending raw inputs

Loop the standard compile protocol — exactly the steps in [knowledge-compile](../../../knowledge-compile/SKILL.md), inlined here for one-shot execution:

```
mcp__plugin_agentlayer_agent__compile_status     # see what's pending
```

If anything is pending, loop:
1. `mcp__plugin_agentlayer_agent__compile_next` — returns `{ itemId, kind, fileName, prompt, meta }` or `{ done: true }`.
2. If `done`, exit the loop.
3. Read the `prompt` field carefully; perform the synthesis using Read/Write/Edit per its instructions.
4. `mcp__plugin_agentlayer_agent__compile_write` with the `itemId`.
5. Goto 1.

When the loop compiled at least one item, run knowledge-compile's [gap pass](../../../knowledge-compile/SKILL.md#gap-pass-on-completion) as written. It is the only writer of `## Open Questions`, a section loaded into every session, and without it the section keeps flagging gaps that were filled long ago.

If nothing is pending, skip to step 2.

Track: how many items processed, any errors.

## 2. Lint + auto-fix

```
mcp__plugin_agentlayer_agent__knowledge_lint with { fix: true }
```

Returns `{ status, message, errors, warnings, suggestions, fixed, reportPath }`. Auto-fix rewrites stale wikilinks and inserts missing backlinks. The remaining `errors` are real — they need human judgment.

## 3. Prune transient memory

```
mcp__plugin_agentlayer_agent__memory_prune
```

Deletes `memory/YYYY-MM-DD*.md` older than the retention window (14 days). Cheap, idempotent. Skip if no daily memory files exist.

## 4. Rewrite stale wikilinks (defensive)

```
mcp__plugin_agentlayer_agent__links_rewrite
```

Lint with `fix:true` already calls this internally — running it again is a no-op when the wiki is clean. Skip if step 2 reported zero auto-fixes.
