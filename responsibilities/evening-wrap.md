---
title: Evening wrap
owns: Each evening the operator finds the day closed out (what shipped, what was drafted, what stalled, the goals, and tomorrow's first moves) without asking for it.
status: proposed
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

End with `changed: Evening wrap written: <the report's title>`, or `error: <why it couldn't be written>`.
