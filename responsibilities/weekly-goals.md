---
title: Weekly goals
category: planning
owns: Every Monday the operator is offered the week's goals to set, as a proposal they can start when they're ready.
status: proposed
covers: [goals-week]
handler: card
schedule: "0 8 * * 1"
schedule-text: Mondays at 8
done-when: This week's card is on the deck.
engage: silent
card: Set this week's goals
prompt: Run /<plugin>:goals week interview, then stop and show me the week.
estimate: 10m
---
The heartbeat posts the card itself on its clock; no agent runs. Start opens the goals interview, which needs the operator in the session.
