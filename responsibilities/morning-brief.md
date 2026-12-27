---
title: Morning brief
category: briefings
owns: Each morning the operator finds the day's brief waiting (up to three picks, what else is due, and a full report behind them) without asking for it.
status: proposed
covers: [briefing-morning]
schedule: "0 7 * * *"
schedule-text: Every morning at 7
catch-up: 11h
done-when: Today's morning brief is written as a report, or the run says why it couldn't be.
engage: always
tools: [Skill, task_query, task_get, task_scan, attention_write, briefing_facts, web_search, report_write, github_run_list, WebSearch, Read, Glob, Grep, Bash]
commands: [date, ls, grep]
timeout: 20m
---
Run the briefing skill's morning brief (`Skill` with `briefing`, then its morning playbook) exactly as an asked-for brief, writing its report. Ask the operator nothing: where the playbook would ask, take its default.

When the report for this morning is already there (a run that wrote it was cut off, or it was asked for by hand), don't write a second: read it and answer as if you had written it.

Your shell runs `date`, `ls`, `grep` and read-only git (`git -C <path> log|status|rev-parse …`), one command at a time with no pipe. Where a step reaches for another command, gather the same with what you have: a project's changed files from `git -C <home> log --since=… --name-only` and `git -C <home> status --porcelain`; a folder with Glob, or `ls` when your host has none; a search with Grep, or `grep -rl`; the default branch with `git -C <code path> rev-parse --abbrev-ref origin/HEAD`. Name something you couldn't gather only when it could change a decision today, in one line; never read it as nothing to report.

**Your answer is the card the operator reads first**, so give only the playbook's card: the header, the line under it, the picks and "Also due", under 150 words, then `Full brief: <the report's absolute path>`. The rest stays in the report, and how you ran stays out of both.

End with `changed: <the first pick>`, or `error: <why it couldn't be written>`. That line is the whole notification: the pick in plain words, under 80 characters, with no task id, link, file path or markdown. With no pick, `changed: Nothing pressing today`.
