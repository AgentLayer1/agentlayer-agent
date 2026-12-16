---
title: Review my teammates' PRs
category: engineering
owns: Every open teammate pull request that isn't a draft and waits on the operator has one card, sized to what it waits for - a full review, a short look at code pushed since they approved, or an answer to a message.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours
done-when: Every open teammate pull request that isn't a draft and that the operator hasn't reviewed, got new commits since their review, or where someone wrote to them since, has its card on the deck, a review saved in the home for its newest commits, or the operator's pending review.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It sweeps every configured repo for open teammate pull requests that aren't drafts, whether or not they request the operator's review, and posts a card for each one waiting on them. One they haven't reviewed, one pushed to since they asked for changes or commented, and one whose author asks for their review again gets the full review (`--draft`). One they approved that got new commits gets a short card that reads only those commits (`--catch-up --draft`); the approval stands through any comment they leave after it. One with only a message to them gets an answer card, the same short run.

A push or a new message raises a fresh card. A merge of the base is not a push, and commits the home already saved a review of raise nothing, even when that review never reached GitHub. A pull request that merges, closes, goes back to draft or gets their pending review at its newest commits retires its card. Start opens a session they watch, and what it drafts waits on GitHub for them to read and submit.

It also clears what other cards and notes still say about a pull request that has since merged or closed, as the other pull request checks do. It needs the GitHub pack, and says so in its line when it can't read GitHub.
