---
title: Monthly self-review
category: brain
owns: Each month the operator is offered the agent's upkeep of its own brain and rules, as a proposal they can start when they're ready.
status: proposed
covers: [self-review]
handler: card
schedule: "0 8 15 * *"
schedule-text: The 15th of each month at 8
done-when: This month's card is on the deck.
engage: silent
card: Run the monthly self-review
prompt: Run /<plugin>:self-review, then stop and show me what needs me.
estimate: 30m
---
The heartbeat posts the card itself on its clock; no agent runs. Start opens the self-review, which asks the operator about each finding.
