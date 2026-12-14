---
title: Answer reviews on my PRs
owns: Every review comment on the operator's open pull requests that aren't drafts gets a verified answer, the accurate ones fixed, and every reply ready for the operator to send.
status: proposed
schedule: every 3h
schedule-text: Every three hours
done-when: Every unresolved thread on the operator's open PRs that aren't drafts, in the repos listed, where someone else spoke last has been answered by a full PR replies run, or is named as left for the next run or for the operator.
engage: on-change
tools: [github_sweep, github_pr_view, github_pr_comments, github_pr_diff, github_pr_checks, github_pr_list, github_issue_view, github_run_view, github_run_log, github_fast_forward, setup_worktree, report_write, Skill, Agent, Read, Grep, Glob, Edit, Write, Bash]
commands: ["bun ${CLAUDE_PLUGIN_ROOT}/skills/engineer/scripts/pr-report.ts", "bun ${CLAUDE_PLUGIN_ROOT}/skills/find-session/scripts/find_session.ts"]
runs-per-day: 4
max-items-per-run: 1
timeout: 60m
stale-after: 2d
repos: []
---
**Find the work.** For each repo in `repos` (the configured codebase when the list is empty), call `github_sweep` with `since` set to your last run's start. If the sweep fails (a rate limit, say), end `error:` naming it; never guess at PRs. Take the operator's own open PRs that aren't drafts (`draft` is false; a draft waits until it's marked ready), newest comment first, at most the number this run allows, and decide where each stands, first match wins:

1. **Every owed thread already holds the operator's pending reply** (the PR's `drafted` count covers them, nothing owed) → nothing to do but wait for their push and submit.
2. **The PR's branch is checked out in a worktree with changes this run didn't make, or the branch is behind or diverged from `origin`** → leave it: the operator may be working there. Name which.
3. **Owed threads exist** (someone else spoke last: a new comment, a reviewer's answer to an earlier reply) → run the playbook below.
4. **Otherwise** → nothing new.

**Run the playbook in full.** Load the `engineer` skill and run its PR replies playbook as `/engineer replies <n> --repo <owner/name> --unattended`, adding `--commit` when you hold the `git-commit-in-worktree` grant, `--draft` when you hold the `github_review_draft` grant, and `--describe` when you hold the `github_pr_update` grant. Everything the playbook does runs: the session that built the branch, judging every comment at the head, fixes with the repo's checks, the self-pass, the comment pass and the report page. A check needing a shell command this agreement doesn't name is listed as not run, never claimed: checks run one command each, naming the worktree by the tool's own folder flag (`pnpm -C <worktree> test`), so they need the repo's check commands among the agreement's `commands`, or a gate tool a plugin gives this job. The first thing on each PR, before any thread, is bringing its base in (the playbook's merge under `--commit`), so everything after works on the code as it will merge; a base that conflicts stops that PR, named on its ⚠️ line. When that merge or the PR changed its dependencies, they're installed with `install_dependencies` under its grant; without the grant, the checks that need them are listed as not run. Commit only fixes whose checks ran and passed, so every commit is ready to push: a fix whose checks failed or couldn't run here stays uncommitted, and its PR's ⚠️ line says which.

**Your answer is a short list, nothing else;** it replaces the playbook's own reply. Everything the playbook found (each thread, the checks that ran and didn't, the building session) stays on its report page. The answer is one line per PR, then at most one line per PR that needs the operator, then the closing line:

```
↩️ Push, then submit your pending review:
- #214 Fix the checkout total (https://github.com/acme/app/pull/214) · 3 replies drafted · main merged · 2 commits, checks passed · description updated
- #220 Add the refunds export (https://github.com/acme/app/pull/220) · 1 reply drafted · no commits
⚠️ #214: decide whether to keep PingPong (report: <page path>)
changed: acme/app#214 @ab12cd3, acme/app#220 @9f8e7d6 ready to push and submit
```

The closing line names each PR by repo, number and short head, never only a count: a closing line that repeats the last run's reads as nothing new, so a count would silence the next PR's alert. A PR with no commits says so, and one whose fixes weren't committed says why in its ⚠️ line (the checkout had uncommitted changes, say). End `changed:` when you committed or drafted something, `waiting:` when everything was already drafted and only the operator's push and submit remain, and `needs-you:` when nothing could be drafted without them.
