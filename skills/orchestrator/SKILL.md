---
name: orchestrator
description: >
  Every session of this home in one view, on every host: what needs you, what's working, what to
  check before closing. Tells open sessions something and updates PR branches, asking first.
  Triggers on "which session needs me", "update my PRs", "orchestrate", /orchestrator.
allowed-tools: Bash, Read, AskUserQuestion, mcp__plugin_agentlayer_agent__github_pr_list, mcp__plugin_agentlayer_agent__github_pr_view, mcp__plugin_agentlayer_agent__github_pr_update_branch
---

# Orchestrator

The home session's view over the agent's other sessions, so the operator can come back to one place and see which of
them needs them. It reads first; its two write actions, Tell and Update PRs, each wait for the operator's yes. It never
closes, deletes or saves anything, and the dashboard's full snapshot stays with `attention checkpoint all`.

**Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Under Codex, which leaves it unset, read it as the plugin root the session
context names, or this skill's base directory two levels up.

## Status (the default)

1. Run `bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" sessions roster --json`, with `--hours=<n>` when the operator asks for a
   longer window (24 hours by default). It reads this home's transcripts on every host, their live files and local git
   only: no prompt, no network, nothing written.
2. Show it as the view below: the agent's name, then the groups in the order the roster gives them, numbered across
   groups so the operator can say "take me to 3". Quieter sessions are a count with "Show all" unless asked for.

   ```text
   Nova · Last 24 hours

   Needs you
     1  Checkout tests    claude   waiting on a permission · 4m ago
   Working
     2  Search filters    codex    working · 2m ago
   Review before closing
     3  Invoice export    claude   2 local edits · 1 unpushed commit

   4 quieter sessions · Show all                     1 unreadable
   ```

   - With nothing in Needs you, lead with "Nothing needs you", or "Nothing waiting in the sessions I could read" when
     `unread` is above zero.
   - Mark the runner's row (`runner: true`) as the home.
   - Each row says facts, side by side, never a verdict: its live state, how long ago, its `facts`, and the `next` step
     from its last checkpoint, labelled as inferred, and as stale once `checkpoint.promptsSince` is above zero.
3. "Take me to N": give its `resume` command, with `cd <this home> && ` before an `agent --codex` one, which finds its
   account by the folder it is typed in. A row with no
   transcript (open, nothing said yet) has no resume command; say so.

## Narrowing

"Just the sessions on `<branch>`" or "for `<task id>`": filter the rows whose `branch`, `title` or `ask` names it. A branch
or a task named in a session is a clue, never proof the session did that work.

## Triage: what to close

When the operator asks what can be closed or tidied:

- **PR facts, only on asking.** For the Review before closing rows with a branch, `github_pr_list` on that repository
  (`state: all`) and match `headRefName`. Add "PR #N merged" or "PR #N open" beside the git facts. A lookup that fails
  leaves the row as it was: unknown stays unknown.
- **Suggest wrapping up** a session whose `checkpoint.state` is `done` with `promptsSince` 0 and no live state. Name it
  and its facts; closing the tab or its worktree is the operator's call.
- **A worktree to remove** goes through the `setup-worktree` skill's audit, dry run and approval, never from here.
- **Tasks stay as they are.** Triage never closes or changes a task.

## Acting on them

Two actions, independent of each other, each on the operator's word:

| The operator says | Do |
| --- | --- |
| "ask them all for a status", "tell my sessions …", "broadcast …" | [tell](references/tell.md): Claude Code only, the exact text and recipients approved once |
| "update my PRs with main", "bring my branches up to date" | [update PRs](references/update-prs.md): a preview, one pick, then `github_pr_update_branch` per PR, which asks each time |

## Boundaries

- Nothing is closed, and nothing is written to the home. A session hears only text the operator approved.
- No GitHub call unless the operator asked for PR facts or an update.
- A denied or refused action is reported, never reached another way (another session, the shell, a retry).
- A session from another home is out of scope, whatever its folder.
