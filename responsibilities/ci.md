---
title: Failing CI on my pull requests
category: engineering
owns: Every open pull request of the operator's that isn't a draft and whose checks fail has a card saying which, with a Start that finds the cause and fixes it.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours
done-when: Each of the operator's open pull requests that isn't a draft passes CI, or its card is on the deck.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It sweeps every configured repo for the operator's open pull requests that aren't drafts (the login from USER.md's "GitHub login:" line) and reads each one's checks, posting a card for each that fails. A push that still fails raises a fresh card; one that passes again, closes, merges or goes back to draft retires its card, and checks GitHub wouldn't give are never read as passing. It needs the GitHub pack, and says so in its line when it can't read GitHub.
