---
title: Clear out finished worktrees
category: engineering
owns: The operator is offered, each week, the worktrees whose work already landed or that a PR review left behind, and that no session is using, to remove.
status: proposed
handler: check
schedule: "0 9 * * 1"
schedule-text: Mondays at 9
done-when: No configured repo has a merged or left-behind review worktree nobody uses, or its card is on the deck.
engage: on-change
---
The heartbeat runs this check itself, with no agent and no model. It lists each configured repo's worktrees and keeps those that no session ran in over the last day and whose branch already landed (merged, squash-merged, or with nothing of its own), or that a PR review made for itself (`<you>/pr-142-review`, `-base`), posting one card per repo. A review worktree holds the author's commits and the review's probe files, so it never looks merged, and a review that ends early leaves it behind. Start runs the setup-worktree audit, which shows each one and asks before removing anything; a review worktree goes with its branch, and so does a review branch no worktree holds any more.
