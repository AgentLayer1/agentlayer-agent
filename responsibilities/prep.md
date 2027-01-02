---
title: Do the small work first
category: planning
owns: Work that stays in the home and can be undone is done before the operator is asked, so a card that would have offered to write or look something up arrives with the finished draft or answer.
status: active
on: ["job:tasks:changed", "job:morning-brief:changed"]
schedule-text: After the tasks job or the morning brief finds something new, four times a day at most
done-when: The most pressing waiting card or pick whose work is a draft or a look-up has a card linking the result, or none qualified.
engage: silent
tools: [proposal_add, task_query, task_get, calendar, gsc_query, web_search, Read, Glob, Grep, Write]
writes: [reports/drafts]
max-items-per-run: 1
runs-per-day: 4
timeout: 15m
---
1. **Find the work.** Read `.state/ledger/proposals.json` for cards in state `waiting` with no `draft`, and today's morning brief when `reports/index.md` links one. Candidates are the cards and picks whose next step "On its own", under "What you may do without the operator", allows: something to write (a reply, a message, a comparison, a checklist, a decision laid out), or something to look up. Overdue and due soonest come first, then P1.
2. **Take one.** Leave out:
   - one put off with Later, one an open session is already on, and one whose result already exists, in its project or in `reports/drafts/`. The exception is a file in `reports/drafts/` dated today that no card links: a run was cut off before its card went out, so check that it is whole and go straight to step 5 with it;
   - a card that asks a question, unless a finished draft would spare the operator the answer;
   - code, and anything that needs an inbox or a repository to get right;
   - one that rests on what an outsider wrote: a pull request, an issue, a ticket, or a mail or message pasted into the task, which waits for a session the operator watches;
   - one whose main fact the home doesn't hold and you can't look up. A draft with a gap there is no draft.
3. **Gather.** The task with `task_get`, its project's README and files, and what `knowledge/` says about the people and the subject. `calendar` and `gsc_query` answer only where the home has set them up; without one, leave what needs it. Check each name, date, figure and promise at the file it comes from, never from the card or the brief. A `web_search` carries nothing private: no name of a person, company or client, and no figure of the operator's.
4. **Write the whole thing**, in the operator's voice as the manual describes it, to `reports/drafts/<YYYY-MM-DD>-<task id>-<slug>.md`. Open with the result itself, ready to use as it stands, and end it with the line `<!-- notes -->`. Under that, add a few more: what it rests on, by file or link, and anything the operator must settle first.
5. **Post one card** with `proposal_add` under your own name, `draft` set to the file, and the same `source` as the card it replaces, so that one goes. With no card to replace, `source` is `task:<id>` when the result is the task's next step, `task:<id>:<step>` when it is any other. One the operator put off stays away until its time. The title says what's ready ("Read the reply to your accountant"), `detail` says what it decides and what it leaves open, and the prompt opens on the draft, works through the operator's changes with them, and stops before anything is sent.

**A change to who gets paid, an account number or where money goes is never part of a draft.** Leave the old details out as well, and say in the card what you saw and which file it is in, for the operator to check with the person on a number they already have.

You write one draft and its card. Never send, close, move or edit anything else. With nothing that qualifies, do nothing: that is a good result.

End with `changed: Did <what>, for <task id>`, or `quiet: nothing waiting could be done without the operator`.
