---
title: Clear out finished worktrees
category: engineering
owns: The operator is offered, each week, the worktrees whose work already landed and that no session is using, to remove.
status: proposed
handler: check
schedule: "0 9 * * 1"
schedule-text: Mondays at 9
done-when: No configured repo has a merged worktree nobody uses, or its card is on the deck.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It lists each configured repo's worktrees and keeps those whose branch already landed (merged, squash-merged, or with nothing of its own) that no session ran in over the last day, posting one card per repo. Start runs the setup-worktree audit, which shows each one and asks before removing anything.
