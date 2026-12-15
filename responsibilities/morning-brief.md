---
title: Morning brief
category: briefings
owns: Each morning the operator finds the day's brief waiting (today's priorities, what moved overnight, the goals, and the first moves) without asking for it.
status: proposed
covers: [briefing-morning]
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

Your shell runs `date` and read-only git (`git -C <path> log|status|rev-parse …`) only. Where a step reaches for another command, gather the same with what you have: a project's changed files from `git -C <home> log --since=… --name-only` and `git -C <home> status --porcelain`, or Glob and Read; a search with Grep; the default branch with `git -C <code path> rev-parse --abbrev-ref origin/HEAD`. What you still can't gather (the finances script's tax line, a Hijri date the playbook computes) is named in the report as not gathered, never read as nothing to report.

End with `changed: Morning brief written: <the report's title>`, or `error: <why it couldn't be written>`.
