# Output

One block, tight. Skip empty sections — don't pad.

```
🔄 Sync complete — <today's date>

📚 Knowledge
  - Compile: <N items processed | already current>
  - Lint: <errors> errors, <warnings> warnings, <suggestions> suggestions (<fixed> auto-fixed)
  - Memory pruned: <N files | none to prune>

⚙️ Flywheel
  - Projects touched: <project1, project2, ...>
  - Tasks closed: <ids | none>
  - Tasks updated/threaded: <ids | none>
  - Untracked work: <n streams, asked below | none>
  - Stalled: <ids, asked below | none>
  - New concepts: <slugs | none>

📋 Tasks
  - Active <count> · Blocked <count> · Overdue <count> · Stale <count> · Recently closed <count>
  - 👉 Needs attention:
      - <overdue/stale items with suggested action — max 3>
      - <priority bumps if any>
  - ↗ Handed off: <id> ← <owner/repo>#<n> closed (<completed | not planned>) · <can't read owner/repo>   (omit when no handed-off issue closed or failed)

📅 Week — <event> overlaps <event>, <day and time> · <task-id> is due <day>, which is already full   (omit when there is neither)

🧹 Brain — <n> stale tasks (<n> dormant) · <n> dormant projects · <n> memory lines · <n> stale articles · <n> broken pins (<their titles>) · <n> stale surfaces · oldest waiting since <date>   (omit when every count is 0)

💻 Code (omit entirely when no repos are configured)
  - <"N repos, all default branches current" | one line per repo/branch that was behind, updated, dirty, diverged, or held by a worktree>

🎯 Attention — <n PRs (n ready) · n reviews owed · n replies owed · n external waiting, the last two with Slack only | a source it couldn't read, in a few words>
  - GitHub: <n> replies owed (<n> new since the last sweep, <n> from bots) · <n> re-reviews · <n> pending reviews · <n> of your PRs conflict with main   (omit without the GitHub pack; "nothing waiting" when all are 0; "can't read <repo>: <reason>" on an error)

🔔 Slack — waiting an hour or more (omit entirely when Slack isn't set up for this agent, as attention skipped it; "nothing waiting" when both lists are empty and no channel is unmapped)
  - You: <from> · #<channel> · <wait, e.g. 2h 10m> → <url>   (one line per `Replies I owe` item, longest wait first; with more than one workspace signed in, `#<channel>` reads `<workspace> #<channel>`)
  - External: <from> · #<channel> · <wait> → <url>   (one line per `External threads waiting` item, the workspace shown the same way)
  - New channels not in the <workspace> map: #<name>, … → /agentlayer:slack sorts them into that workspace's map   (one line per workspace, from `unmapped`; omit when empty, and when it's `null` (no map yet) say `no channel map for <workspace> yet` instead)
  - <"+<n> more on the attention page" past 10 lines in total | "can't read <channels>" when the group carried an unavailable note | "<workspace>: <its error, in a few words>" for an unavailable workspace>

🎫 Support (omit entirely when no helpdesk is configured; one entry per queue)
  - <project slug | no project | <connection>, no profile yet>, last 24h: <total, or total+ when more is true> <open | all-status> tickets active (<status> <n> · …) · <n> unassigned · <n> opened in the window
    Tags: <tag> <n> · … (top six, then other <n>)   (omit when the count is zero)
    Reviews, last 24h: <total> · ★5 <n> · ★4 <n> · ★3 <n> · ★2 <n> · ★1 <n>   (only for a profile with an App Store app; every bucket shown, zeros too; "Apple's feed was blank; not counted" when nothing was read; <n> new since <since> when the new-since read found any)

💰 Finances (omit entirely when the home has no projects/finances/data/)
  - <n> filed · <n> closed as resolved   (the plan's missing and resolved; "nothing new" when both are empty)
  - <n> categories suggested for new payees · <approved>% of lines approved   (from the suggest run and the page's approval counts)
  - <title> (<id>)   (one line per task filed, payments first)
  - Page: <HOME>/projects/finances/dashboard.html

📊 Dashboard — <HOME>/dashboard.html refreshed

💾 Brain — before: <1 commit (<n> files) | clean> · after: <N commits (knowledge, projects, reports, state) | clean>   (a guard both hit is one clause instead: skipped (<reason>) | blocked (<detail>))
  - left uncommitted: <paths — only when the script reports any>

📅 Cadence (only when something is due — omit entirely when the cadence check returns [])
  - <label> due (last set <lastRun | never>) → /<invoke>

⬆️ Upgrade (only when drift detected — omit entirely when up to date)
  - <Plugin vINSTALLED installed · home migrated to vBASELINE — run /upgrade>
  - <or: Run /upgrade to enable update tracking>

⚠️ Lint errors (if any)
  - <one line per error, with file path>

💡 Suggested next moves
  - <2-3 concrete tasks the user could pick up right now, based on what's actually open — each freshness-checked per step 13's gate; drop anything already handled (often in the sessions this sync just compiled), favour today's deltas over stale Pending bullets>
```

If everything is clean: a one-liner is the right output.

```
✅ Sync complete — wiki healthy, <N> active tasks, nothing flagged.
```

A pending upgrade, a due cadence item or anything in `🔔 Slack` is "something flagged" — if any fired, don't use the clean one-liner; keep the `⬆️ Upgrade`, `📅 Cadence` and `🔔 Slack` lines so the nudge isn't swallowed:

```
✅ Sync complete — wiki healthy, <N> active tasks. ⬆️ Plugin vINSTALLED — run /upgrade.
```

If a briefing arg was supplied, append the briefing block below the sync block (or below the one-liner). Two blocks, one message — sync on top, briefing underneath. Don't merge them; the shapes are distinct on purpose.

The output block is the last *text* of the run. The step-13 interview, when it fires, comes after it as the closing `AskUserQuestion` — emit the block, then ask. On a clean bill there's no interview; the block (or one-liner) is the end.
