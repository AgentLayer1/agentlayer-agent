---
title: Answer reviews on my PRs
category: engineering
owns: Every open pull request of the operator's that isn't a draft and has review comments waiting on them has a card whose Start fixes what's right and drafts the replies.
status: proposed
handler: check
schedule: every 3h
schedule-text: Every three hours
done-when: Every comment on the operator's open pull requests that aren't drafts, where someone else spoke last, has its pull request's card on the deck or the operator's pending reply.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It sweeps every configured repo for the operator's open pull requests that aren't drafts and posts a card for each with review comments waiting on them. A new comment raises a fresh card; a pull request that merges, closes, goes back to draft or has every thread answered retires its card. Start opens a session they watch that runs the engineer skill's full replies playbook with `--commit --draft --describe`: it judges every comment against the code, merges the base in when the branch is behind, fixes what's right and commits it, reviews the operator's own diff for what a reviewer missed, drafts the replies GitHub can hold as their pending review, leaves the rest (a conversation comment, an answer to a review's summary) as text to paste, and corrects the PR description when the fixes made it untrue. What's left for the operator is to push and submit. When the home already saved replies for the newest comment on the same head and none reached GitHub, the card only posts them: Start drafts the saved replies with `--draft` and runs nothing again. It needs the GitHub pack, and says so in its line when it can't read GitHub.
