---
title: Keep the agent up to date
category: brain
owns: The operator hears when a new release of the plugin is out, with the steps to update it the way it's installed here, and when this home lags the plugin it runs.
status: active
handler: check
schedule: every 2d
on: [sync.completed]
schedule-text: Every two days, and after each full sync
done-when: The home runs the latest release, or its card is on the deck.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It asks GitHub for the newest release tag of the repo the plugin's manifest names (no token, over git), compares it with the running plugin, and posts one card per release. Start walks through the update for how the plugin is installed: a Claude Code or Codex marketplace, a clone of upstream, or a fork, which merges upstream's tag into itself. When the plugin is current but this home isn't, the card runs the upgrade instead. It also runs after each full sync, so a card for an update you've since made retires then rather than days later. GitHub out of reach is quiet and keeps any card waiting.
