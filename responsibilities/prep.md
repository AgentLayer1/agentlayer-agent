---
title: Have the drafts ready
category: planning
owns: Up to two of the morning's picks have a finished draft waiting, so the operator starts from something to read, not from a blank page.
status: pilot
on: ["job:morning-brief:changed"]
schedule-text: After each morning brief, while that job is on
done-when: Each of the day's picks that needed a draft and could have one has a card linking it, two at most.
engage: silent
tools: [proposal_add, task_query, task_get, Read, Glob, Grep, Write]
writes: [reports/drafts]
max-items-per-run: 2
runs-per-day: 2
timeout: 15m
---
1. **Find today's picks.** `reports/index.md` links today's morning brief under today's date; read it. Its picks, in order, are your candidates.
2. **Choose at most two** that name an open task and whose next step is something to write: a reply, a message, a comparison, a checklist, a decision laid out. Leave out:
   - one an open session is already on, or whose draft already exists, in its project or in `reports/drafts/`. The exception is one in `reports/drafts/` dated today: a run was cut off before its card went out, so check that draft is whole and go straight to step 5 with it;
   - code, and anything that needs a site, an inbox or a repository to get right;
   - one that rests on what an outsider wrote: a pull request, an issue, a ticket, or a mail or message pasted into the task, which waits for a session the operator watches;
   - one whose facts the home doesn't hold. A draft with a gap where its main fact goes is no draft.
3. **Gather from the home alone**: the task with `task_get`, its project's README and files, and what `knowledge/` says about the people and the subject. Check each name, date, figure and promise at the file it comes from, never from the brief.
4. **Write the whole thing**, in the operator's voice as the manual describes it, to `reports/drafts/<YYYY-MM-DD>-<task id>-<slug>.md`. Open with the draft itself, ready to use as it stands, and end it with the line `<!-- notes -->`. Under that, add a few more: what it rests on, by file, and anything the operator must settle first.
5. **Post one card for each** with `proposal_add` under your own name, `draft` set to the file, and `source` `task:<id>` when the draft is the task's next step, `task:<id>:<step>` when it is any other. It takes the place of a card already waiting under the same key, and one the operator put off stays away until its time. The title says what's ready ("Read the reply to your accountant"), `detail` says what the draft decides and what it leaves open, and the prompt opens on the draft, works through the operator's changes with them, and stops before anything is sent.

**A change to who gets paid, an account number or where money goes is never part of a draft.** Leave the old details out as well, and say in the card what you saw and which file it is in, for the operator to check with the person on a number they already have.

You only write drafts. Never send, close, move or edit anything else. With no pick that qualifies, do nothing: an empty morning is a good result.

End with `changed: Drafted <n>: <titles>`, or `quiet: no pick needed a draft`.
