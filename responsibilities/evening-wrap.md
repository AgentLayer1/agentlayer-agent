---
title: Evening wrap
category: briefings
owns: Each evening the operator finds the day closed out (what shipped, what was drafted, what stalled, the goals, and tomorrow's first moves) without asking for it.
status: proposed
covers: [briefing-evening]
schedule: "0 19 * * *"
schedule-text: Every evening at 7
done-when: Today's evening wrap is written as a report, or the run says why it couldn't be.
engage: always
tools: [Skill, task_query, task_get, task_scan, attention_write, web_search, report_write, github_run_list, WebSearch, Read, Glob, Grep, Bash]
commands: [date]
runs-per-day: 1
timeout: 20m
---
Run the briefing skill's evening wrap (`Skill` with `briefing`, then its evening playbook) exactly as an asked-for wrap, writing its report. Ask the operator nothing: where the playbook would ask, take its default and say so in the report.

Your shell runs `date` and read-only git (`git -C <path> log|status …`) only. Where a step reaches for another command, gather the same with what you have: a project's changed files from `git -C <home> log --since=… --name-only` and `git -C <home> status --porcelain`, or Glob and Read; the tasks closed today with Grep (`^closed: <date>` in `projects/**/*.md`). What you still can't gather (a Hijri date the playbook computes) is named in the report as not gathered, never read as nothing to report.

End with `changed: Evening wrap written: <the report's title>`, or `error: <why it couldn't be written>`.
