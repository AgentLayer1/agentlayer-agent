---
title: Keep the tasks moving
category: planning
owns: The operator always sees, as proposals, the tasks that are due or ready for their next step, and the summary at the top of TASKS.md is current.
status: active
handler: tasks
schedule: heartbeat
schedule-text: Every 55 minutes (the heartbeat's interval) while you're around, when anything it reads has changed
done-when: Every overdue or due-this-week P0/P1 task, and the next step of every active P1 task, has a proposal, one the operator left unanswered, or a session already on it, and the tasks summary is current.
engage: silent
tools: [proposal_add, task_query, task_get, Read, Grep, Glob, Edit]
writes: [projects/TASKS.md]
runs-per-day: 16
timeout: 15m
---
1. **The summary first.** Your brief's "The tasks summary" section says whether to write, rewrite or leave the summary at the top of `projects/TASKS.md`; when it says to write it, do that first, with Edit, as it says. It is the one edit you make.
2. **Gather** with `task_query`: overdue and due-this-week P0/P1 tasks first, then the next unchecked step of an active P1 task (`task_get` for its checklist). Source key `task:<id>`, or `task:<id>:<step>` for a second step on a task that has a card.
3. **Propose** what the operator should take up, following "Proposing sessions" above, under the name `tasks`, and retire your cards whose task closed, moved on, or that an open session now covers.

End with `changed: Proposed <n>, retired <n>: <titles>` when you added or retired a card or rewrote the summary, else `quiet: nothing new worth proposing`.
