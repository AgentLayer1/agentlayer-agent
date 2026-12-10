---
title: Answer reviews on my PRs
owns: Every review comment on the operator's open pull requests gets a checked answer, with the accurate ones fixed in a local commit and every reply drafted on GitHub for the operator to send.
status: proposed
schedule: every 3h
schedule-text: Every three hours
done-when: Every unresolved thread on the operator's open PRs, in the repos listed, where someone else spoke last has a fix committed locally or a reply drafted, or is named as left for the next run.
engage: on-change
tools: [github_sweep, github_pr_view, github_pr_comments, github_pr_diff, github_pr_checks, setup_worktree, Skill, Agent, Read, Grep, Glob, Edit, Write, Bash]
runs-per-day: 4
max-items-per-run: 3
timeout: 45m
stale-after: 2d
repos: []
---
For each repo in `repos` (the configured codebase when the list is empty), call `github_sweep` and take the operator's own open PRs that owe an answer: an unresolved review thread where someone else spoke last. A PR whose every owed thread already carries a pending reply of the operator's (a comment whose review state is `PENDING` in `github_pr_comments`) has nothing new; skip it. Work the PRs with new comments first, at most the number this run allows.

For each PR, load the `engineer` skill and follow its **PR replies** playbook, with these changes for a run nobody watches:

1. **The worktree.** Check out the PR's branch with `setup_worktree` (the playbook's step 1). All edits go there, never in the main checkout.
2. **Skip the self-pass** (step 6) and the review page (step 9). The operator asks for those when they want them.
3. **Commits.** With the `git-commit-in-worktree` grant, commit each group of related fixes with its suggested message, one command at a time: `git -C <worktree> add <paths>`, then `git -C <worktree> commit -m "<message>"`. Never push; the operator reads the commits and pushes. Without the grant, leave the fixes uncommitted, as the playbook says.
4. **Checks.** Run a build or test only through a shell command this agreement names. A check you had no command for is listed as not run, never claimed.
5. **Replies.** With the `github_review_draft` grant, put every reply on the PR's pending review with `github_review_draft` (`replies`, each with the thread's id), one call per PR. A reply about a fix is written for when the operator sends it, after they push: it names the commit by its short SHA as already on the branch ("Fixed in 9a1b2c3."), never "not pushed yet". Your report tells the operator to push before submitting. Without the grant, the replies go in your report, each under its thread's link.

Your report lists each PR: the threads answered, fixed and pushed back on, the commits made (SHA and message), the checks that ran and the ones that didn't, and what is left for the next run. End `changed:` when you committed or drafted something, `waiting:` when everything is drafted and only the operator's push and submit remain, and `needs-you:` when a thread needs a decision only the operator can make, naming it.
