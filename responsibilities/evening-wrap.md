---
title: Evening wrap
category: briefings
owns: Each evening the operator finds the day closed out (what shipped, what was drafted, what stalled, the goals, and tomorrow's first moves) without asking for it.
status: proposed
covers: [briefing-evening]
schedule: "0 19 * * *"
schedule-text: Every evening at 7
catch-up: 8h
done-when: Today's evening wrap is written as a report, or the run says why it couldn't be.
engage: always
tools: [Skill, task_query, task_get, task_scan, attention_write, briefing_facts, web_search, report_write, github_run_list, WebSearch, Read, Glob, Grep, Bash]
commands: [date, ls, grep]
timeout: 20m
---
Run the briefing skill's evening wrap (`Skill` with `briefing`, then its evening playbook) exactly as an asked-for wrap, writing its report. Ask the operator nothing: where the playbook would ask, take its default and say so in the report.

When the wrap for the day you are closing is already there (a run that wrote it was cut off, or it was asked for by hand), don't write a second: read it and answer as if you had written it. Go by the day its title names, not its file's date: one written just after midnight closed the day before, and today still needs its own.

Your shell runs `date`, `ls`, `grep` and read-only git (`git -C <path> log|status …`), one command at a time with no pipe. Where a step reaches for another command, gather the same with what you have: a project's changed files from `git -C <home> log --since=… --name-only` and `git -C <home> status --porcelain`; a folder with Glob, or `ls` when your host has none; the tasks closed today with Grep, or `grep -rl '^closed: <date>' <home>/projects`. Name something you couldn't gather only when it could change a decision, in one line; never read it as nothing to report.

End with `changed: Tomorrow first: <the first of tomorrow's first moves>`, or `error: <why it couldn't be written>`. That line is the whole notification: the move in plain words, under 80 characters, with no task id, link, file path or markdown. With no move, `changed: Nothing waits for tomorrow`.
