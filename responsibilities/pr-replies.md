---
title: Answer reviews on my PRs
owns: Every open pull request of the operator's that isn't a draft and has review comments waiting on them has a card whose Start fixes what's right and drafts every reply.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours
runs-per-day: 8
done-when: Every thread on the operator's open pull requests that aren't drafts, where someone else spoke last, has its pull request's card on the deck or the operator's pending reply.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It sweeps every configured repo for the operator's open pull requests that aren't drafts and posts a card for each with review comments waiting on them. A new comment raises a fresh card; a pull request that merges, closes, goes back to draft or has every thread answered retires its card. Start opens a session that runs the engineer skill's replies with `--commit --draft`: in a session they watch, it merges the base in when the branch is behind, fixes what's right and commits it, drafts the replies GitHub can hold as their pending review, and leaves the rest (a conversation comment, an answer to a review's summary) as text to paste. Nothing is pushed or submitted. It needs the GitHub pack, and says so in its line when it can't read GitHub.
