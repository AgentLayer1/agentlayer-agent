---
title: Review my teammates' PRs
owns: Every open teammate pull request that isn't a draft and waits on the operator's review has a card whose Start runs the full review and drafts it as their pending review.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours
done-when: Every open teammate pull request that isn't a draft and that the operator hasn't reviewed, was pushed to since their review, or whose author answered them, has its card on the deck or the operator's pending review at its head.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It sweeps every configured repo for open teammate pull requests that aren't drafts, whether or not they request the operator's review, and posts a card for each one waiting on them: not reviewed yet, pushed to since their review, or with the author's answer to their comments. A push or a new answer raises a fresh card; a pull request that merges, closes, goes back to draft or gets their pending review retires its card. Start opens a session that runs the engineer skill's review with `--draft`, so every step asks as an attended session does, and the review waits on GitHub for them to read and submit. It needs the GitHub pack, and says so in its line when it can't read GitHub.
