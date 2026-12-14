---
title: Review my teammates' PRs
owns: Every open teammate pull request that isn't a draft, whether or not it requests the operator's review, has a full, verified review ready for them to read and submit, and every author's answer to their comments is checked against the code.
status: proposed
schedule: every 3h
schedule-text: Every three hours
done-when: Every open teammate PR in the repos listed that isn't a draft and that the operator hasn't reviewed, was pushed to since their last review, or has an author's answer to their comments, has a review drafted at its current head by a full PR review run, or is named as left for the next run or for the operator.
engage: on-change
tools: [github_sweep, github_pr_view, github_pr_comments, github_pr_diff, github_pr_checks, github_pr_list, github_issue_view, github_run_view, github_run_log, github_fast_forward, setup_worktree, remove_worktree, report_write, Skill, Agent, Read, Grep, Glob, Edit, Write, Bash]
commands: ["bun ${CLAUDE_PLUGIN_ROOT}/skills/engineer/scripts/pr-report.ts"]
runs-per-day: 4
max-items-per-run: 1
timeout: 60m
stale-after: 1d
repos: []
---
**Find the work.** For each repo in `repos` (the configured codebase when the list is empty), call `github_sweep` with `since` set to your last run's start and `everyTeammate: true`. If the sweep fails (a rate limit, say), end `error:` naming it; never guess at PRs. Every open teammate PR that isn't a draft is yours to review, whether or not it requests the operator's review: a draft waits until it's marked ready. Take those whose `review` is `owed` or `re-review`, and those where an author answered one of the operator's comments since, oldest first, at most the number this run allows. One whose `review` is `pending` waits on the operator and takes none of those slots: list it on its ⚠️ line. When the sweep's notes say a search was cut off at its limit, say so on a ⚠️ line, since a PR past it wasn't seen. For each one taken, read `github_pr_comments` (the operator's reviews carry the head each was written at) and decide where it stands, first match wins:

1. **The operator's pending review is at the PR's current head** → nothing to do but wait for them to read and submit it.
2. **The operator's pending review is at an older head** (the author pushed before it was submitted) → leave it: the operator submits or discards it, and the next run re-reviews from there. Never delete or rewrite a pending review; the operator may have edited it.
3. **A prior review exists and the head moved, or the author answered the operator since** → run the playbook below; it makes this a re-review.
4. **The operator hasn't reviewed it yet**, requested or not → run the playbook below, a first review.
5. **Otherwise** → nothing new.

**Run the playbook in full.** Load the `engineer` skill and run its PR review playbook as `/engineer review <n> --repo <owner/name> --unattended`, adding `--draft` when you hold the `github_review_draft` grant. Everything the playbook does runs: the fan-out sized by its own rules, every finding verified, the outcome probes, the re-review's check of each prior finding and of each "fixed in …" claim, and the report page. A check needing a shell command this agreement doesn't name is listed as not run, never claimed (checks run one command each, naming the worktree by the tool's own folder flag, so they need the repo's check commands among the agreement's `commands`, or a gate tool a plugin gives this job), and a probe that couldn't run leaves its claim as a question.

**Your answer is a short list, nothing else;** it replaces the playbook's own reply. Everything the playbook found (each finding, the checks that ran and didn't, the worktree kept) stays on its report page. The answer is one line per PR, then at most one line per PR that needs the operator, then the closing line:

```
🔍 Read and submit your pending review:
- #214 Fix the checkout total, by Ada (https://github.com/acme/app/pull/214) · request changes · 2 comments
- #220 Add the refunds export, by Ace (https://github.com/acme/app/pull/220) · approve · 0 comments
⚠️ #214: the pending review is at an older head; submit or discard it first (report: <page path>)
changed: acme/app#214 @ab12cd3, acme/app#220 @9f8e7d6 reviews ready to submit
```

The closing line names each PR by repo, number and short head, never only a count: a closing line that repeats the last run's reads as nothing new, so a count would silence the next PR's alert. The verdict is the one the operator would submit with (approve, comment, request changes). End `changed:` when you drafted something, `waiting:` when every draft was already in place, and `needs-you:` when a PR can't be reviewed without them, naming it on its ⚠️ line.
