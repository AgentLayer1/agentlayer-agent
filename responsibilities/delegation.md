---
title: Turn repeated answers into rules
category: brain
owns: When the operator keeps taking a job's advice on the same kind of question, they're offered a rule that would stop it asking.
status: active
handler: check
schedule: every 1d
schedule-text: Once a day
done-when: Every kind of question a job asked whose advice was taken five times running has a card on the deck, or the operator already decided on one.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model: it counts the answers in the inbox's own record. Five in a row that took the same job's advice, each doing the same thing, post one card. Saying yes opens a session that shows the one line it would add to `extensions/delegation.md` and writes it only after a second yes; saying no waits for five new answers. Nothing here changes a rule by itself, and no rule lets a job do what its own tools don't.
