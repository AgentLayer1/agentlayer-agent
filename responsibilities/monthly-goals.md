---
title: Monthly goals
category: planning
owns: On the first of each month the operator is offered last month's report card and this month's themes to set, as a proposal they can start when they're ready.
status: proposed
covers: [goals-month]
handler: card
schedule: "0 8 1 * *"
schedule-text: The 1st of each month at 8
done-when: This month's card is on the deck.
engage: silent
card: Set this month's goals
prompt: Run /<plugin>:goals month, then stop and show me the month.
estimate: 15m
---
The heartbeat posts the card itself on its clock; no agent runs. Start opens the goals interview, which needs the operator in the session.
