---
title: Keep the full sync on time
category: brain
owns: The operator is offered a full sync, as a card, whenever the last one is three days old or more.
status: active
handler: check
schedule: every 1d
on: [sync.completed]
schedule-text: Once a day, and after each full sync, when the last one is three days old or more
done-when: A full sync ran in the last three days, or its card is on the deck.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model: it reads when the last full sync finished and posts one card when it's three days old or more, the same day the sync notice starts to hint. It also runs after each full sync (`on: sync.completed`), which retires the card at once. Start runs the sync in a session, since it asks the operator along the way.
