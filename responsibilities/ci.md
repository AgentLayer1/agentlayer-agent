---
title: Failing CI on my pull requests
owns: Every open pull request of the operator's whose checks fail has a card saying which, with a Start that finds the cause and fixes it.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours
runs-per-day: 8
done-when: Each of the operator's open pull requests passes CI, or its card is on the deck.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It lists the operator's open pull requests in every configured repo (the login from USER.md's "GitHub login:" line) and reads each one's checks, posting a card for each that fails; one that passes again, closes or merges retires its card. It needs the GitHub pack, and says so in its line when it can't read GitHub.
