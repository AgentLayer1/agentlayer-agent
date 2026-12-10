---
title: Morning brief
owns: Each morning the operator finds the day's brief waiting (today's priorities, what moved overnight, the goals, and the first moves) without asking for it.
status: proposed
schedule: "0 7 * * *"
schedule-text: Every morning at 7
done-when: Today's morning brief is written as a report, or the run says why it couldn't be.
engage: always
tools: [Skill, task_query, task_get, task_scan, attention_write, web_search, report_write, github_run_list, WebSearch, Read, Glob, Grep, Bash]
commands: [date]
runs-per-day: 1
timeout: 20m
---
Run the briefing skill's morning brief (`Skill` with `briefing`, then its morning playbook) exactly as an asked-for brief, writing its report. Ask the operator nothing: where the playbook would ask, take its default and say so in the report.

End with `changed: Morning brief written: <the report's title>`, or `error: <why it couldn't be written>`.
