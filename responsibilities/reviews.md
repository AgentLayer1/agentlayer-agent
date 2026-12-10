---
title: Review my teammates' PRs
owns: Every pull request waiting on the operator's review has a verified review drafted on GitHub for them to read and submit, and every author's answer to their comments is checked against the code.
status: proposed
schedule: every 3h
schedule-text: Every three hours
done-when: Every PR in the repos listed that requests the operator's review, or was pushed to since their last review, has a pending review drafted at its current head, or is named as left for the next run.
engage: on-change
tools: [github_sweep, github_pr_view, github_pr_comments, github_pr_diff, github_pr_checks, github_pr_list, setup_worktree, Skill, Agent, Read, Grep, Glob, Write, Bash]
runs-per-day: 4
max-items-per-run: 2
timeout: 60m
stale-after: 1d
repos: []
---
For each repo in `repos` (the configured codebase when the list is empty), call `github_sweep` and take the teammates' PRs whose `review` says the operator owes one: requested, a re-review after a push, or their own review left pending. Add the PRs where an author answered one of the operator's comments since your last run. A PR whose pending review you already drafted at its current head has nothing new; skip it. Work the oldest request first, at most the number this run allows.

For each PR, load the `engineer` skill and follow its **PR review** playbook (a re-review when a prior review of the PR exists), with these changes for a run nobody watches:

1. **The worktree.** The playbook's throwaway `pr-<n>-review` worktree, made with `setup_worktree`. Leave it in place when you finish and name it in your report; the next re-review reuses it.
2. **Fan-out as the playbook sizes it**, through `Agent`. Every finding is verified before it is drafted, as the playbook says.
3. **Checks.** Run a build, test or probe only through a shell command this agreement names. A check you had no command for is listed as not run, never claimed, and a probe that couldn't run leaves its claim as a question.
4. **No tests PR and no review page.** Skip the playbook's offer of a tests PR and its saved page.
5. **Answers to the operator's comments.** For each thread where the operator commented and the author answered since, check the answer at the head: a claimed fix is read in the code, never taken on trust. Draft a reply saying what you found.
6. **The draft.** With the `github_review_draft` grant, put the review on GitHub with `github_review_draft`, one call per PR: each finding's paste-ready comment as a `comments` entry on its `file:line` at the head, the answers from step 5 as `replies`, and the playbook's summary as `summary`. Whether to approve or request changes is the operator's call when they submit; say which you'd pick in your report. Without the grant, every comment and reply goes in your report under its PR, with its anchor.

Your report lists each PR: its verdict, the findings by severity, the replies drafted, the checks that ran and the ones that didn't, and the worktree it used. End `changed:` when you drafted something, `waiting:` when every draft is in place and only the operator's read and submit remain, and `needs-you:` when a PR can't be reviewed without them (it doesn't build with the commands you have, or its diff is past what one run can read), naming it.
