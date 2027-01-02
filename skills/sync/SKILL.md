---
name: sync
description: End-to-end refresh — fast-forward configured code repos, compile pending raw inputs, lint and fix the wiki, run a flywheel pass, surface what needs attention (a pending plugin upgrade, a planning or review skill that's come due), optionally chain into a morning or evening briefing, refresh attention and both dashboards, snapshot the brain at both ends when the HOME repo is local-only, and close with concrete next steps to act on now or queue as a task. Heavier than a briefing pulse, lighter than running each skill by hand.
allowed-tools: mcp__plugin_agentlayer_agent__brain_refresh_start, mcp__plugin_agentlayer_agent__brain_refresh_finish, mcp__plugin_agentlayer_agent__github_fast_forward, mcp__plugin_agentlayer_agent__helpdesk_connections, mcp__plugin_agentlayer_agent__helpdesk_stats, mcp__plugin_agentlayer_agent__appstore_reviews, mcp__plugin_agentlayer_agent__github_sweep, mcp__plugin_agentlayer_agent__compile_status, mcp__plugin_agentlayer_agent__compile_next, mcp__plugin_agentlayer_agent__compile_write, mcp__plugin_agentlayer_agent__knowledge_lint, mcp__plugin_agentlayer_agent__memory_prune, mcp__plugin_agentlayer_agent__links_rewrite, mcp__plugin_agentlayer_agent__dashboard, mcp__plugin_agentlayer_agent__proposal_add, mcp__plugin_agentlayer_agent__report_write, mcp__plugin_agentlayer_agent__task_query, mcp__plugin_agentlayer_agent__task_get, mcp__plugin_agentlayer_agent__task_scan, mcp__plugin_agentlayer_agent__task_update, mcp__plugin_agentlayer_agent__task_thread, mcp__plugin_agentlayer_agent__task_close, mcp__plugin_agentlayer_agent__task_create, mcp__plugin_agentlayer_agent__calendar, mcp__plugin_agentlayer_agent__web_search, WebSearch, Skill(agentlayer:attention), Skill(agentlayer:goals), Skill(agentlayer:roadmap), Skill(agentlayer:self-review), Skill(agentlayer:engineer), Skill(agentlayer:slack), AskUserQuestion, Read, Write, Edit, Glob, Grep, Bash
---

# Sync

> **Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Claude Code writes the real path there when it loads this file; Codex leaves it unfilled, and there the plugin root is the one the session context names, or, in a session without one, this skill's base directory two levels up (the `<skill>` block's `<path>`). Playbook commands write `<plugin root>`: put this path in its place before running one, since no shell fills it in.

One pass through every maintenance op, in dependency order, ending in a single status line the user can scan in a second. Use this when you've been away for a while, when you want to start a session fresh, or when something feels stale and you don't want to think about which skill to run.

## Arguments

Optional first arg selects a briefing to chain after sync completes, or `brain` for the heartbeat's refresh:

- `brain` — the brain refresh the heartbeat runs on its own, every six hours while there is something new to absorb. See [Brain refresh](#brain-refresh-brain) below: it replaces the rest of this section and the protocol's step list.

- `morning` — run the briefing skill's [morning](../briefing/references/playbooks/morning.md) playbook at step 10.
- `evening` — run the briefing skill's [evening](../briefing/references/playbooks/evening.md) playbook at step 10.
- _(none)_ — pick automatically, catch-up-aware: a forgotten morning brief still runs in the afternoon instead of silently becoming an evening one. Check whether a morning brief already ran today (day starts at 3am): glob `<HOME>/reports/{briefings,responsibilities}/<today>-*-morning.md`, or read today's section of `reports/index.md` if the SessionStart hook already injected it. Then:
  - **No morning brief today and it's 3am–9pm** → **morning** (catch-up — even at 5pm).
  - **Morning already ran, or it's 9pm–3am** → **evening** (past 9pm the day is closing; a morning brief would be theater).
  - (`date +%H` if today's time isn't already in context.) State which briefing was auto-selected — and why, if it's a catch-up morning — in the output header.
  - **The heartbeat's briefings come first.** Before picking, run `bun "<plugin root>/skills/sync/scripts/on-duty.ts"`: it prints what the heartbeat's jobs on duty cover, which is nothing while the heartbeat is off. A briefing listed there (`briefing-morning`, `briefing-evening`) is the heartbeat's to write on its schedule, so the pick skips it, and with nothing left sync chains no briefing and the header says the heartbeat writes it. A briefing named as the first arg still runs.

The briefing reads the post-sync state, so it's strictly better than running the briefing standalone against stale data. Output gets a second block appended (see [Output](references/playbooks/output.md)).

### Brain refresh (`brain`)

The heartbeat runs this unattended, so nobody is there to answer: **never call `AskUserQuestion`**, and never offer, nudge or interview. What needs the operator (goals, self-review, cadences, briefings, the closing interview) stays in a full sync they run; the refresh only keeps the brain current, which also makes that sync quicker. It has no shell and never touches a code folder, on any host: two tools do what a sync does with scripts, and the code checkouts wait for a sync. Run these steps, in order, and nothing else:

1. **Open**: `mcp__plugin_agentlayer_agent__brain_refresh_start`, which takes the lock and saves the home. When it returns `SYNC_RUNNING`, a sync or another refresh already runs: stop there, without the close, which would end that one, and end with `🧠 Brain refresh skipped: a <holder.kind> has been running since <holder.startedAt as HH:MM>.`
2. **Steps 1–4**: compile, lint, prune, links.
3. **Step 5**: the flywheel pass, with sync's overrides and three more. The daily summaries to catch up on are the `summaries` the open returned, plus each day this run compiled. Find the roadmap's data block with Grep. Skip its archive sweep, which the close does. And advance a task only by what its record needs (a thread entry, a changed status or date, a close), never by writing code or a draft. Its stalled tasks are listed, never asked about: the heartbeat's `tasks` responsibility, which runs after the refresh, turns them into proposals.
4. **Close**: `mcp__plugin_agentlayer_agent__brain_refresh_finish`, always, even after a step failed. It files closed tasks away, rebuilds the pages, records the run as a brain refresh (so the full-sync nudge keeps nudging), commits the brain's history and frees the lock.

Steps 1–4 are in [preflight-and-compile](references/playbooks/preflight-and-compile.md) and step 5 in [flywheel-and-attention](references/playbooks/flywheel-and-attention.md).

Skip every other step, and write no output block. End with one line, which the heartbeat records as the run's line on the dashboard's Heartbeats page, so nothing goes on a line after it: `🧠 Brain refreshed: compiled <n>, lint fixed <n>, flywheel closed <n>, stalled <n>.`, with the stalled tasks appended to that same line as `<id> (<n>d)`, comma-separated, when there are any. A step that fails is one clause on that line (`compile failed: <reason>`), never a stop, and so is any part the close returns as `failed`.

## Why this shape

Most maintenance ops have a natural order: compile feeds lint feeds the wiki state that briefings read. Running them piecemeal works but leaves you reconciling: did I compile before I lint? Did the dashboard update? `sync` runs the full chain and tells you the outcome — pass, partial, or fail — with the report paths anchored.

## Protocol

Each group of steps is a playbook in `references/playbooks/`. Read one when the run reaches it, not before, and follow its steps in order.

| Steps | Playbook | What happens |
|---|---|---|
| Before 0, 0–4 | [preflight-and-compile](references/playbooks/preflight-and-compile.md) | Take the sync lock and save the home, refresh the code checkouts, compile, lint, prune, rewrite links |
| 5–6 | [flywheel-and-attention](references/playbooks/flywheel-and-attention.md) | The flywheel pass with sync's overrides, then what needs attention: the task scan, a pending upgrade, cadence, finances, support and App Store counts, handed-off issues, GitHub, the brain's inventory |
| 7–11 | [briefing-and-dashboards](references/playbooks/briefing-and-dashboards.md) | Read the settled state and write the tasks summary, the attention queue, the session radar, the briefing, the dashboards |
| 12–13 | [history-and-closing](references/playbooks/history-and-closing.md) | Commit the brain history and release the lock, then the closing interview |
| After 12 | [output](references/playbooks/output.md) | The output block, emitted before step 13's interview |

## Boundaries

- **Don't synthesize the compile prompt's content here.** Step 1 follows the compile loop verbatim — the `prompt` field tells you what to do for each item; don't improvise.
- **Don't auto-close tasks based on lint output.** Lint reports orphan articles, not task health.
- **Don't open new tasks from this skill.** Surface "needs attention" items in the summary; let the user choose what to file.
- **One pass only.** If a step fails 3 times, surface the error and stop. Don't loop indefinitely.
- **Step 0 is fast-forward only.** Never rebase, reset, force, stash, commit, or check out a different branch to make a pull succeed. A diverged, dirty, or worktree-held branch gets reported, not resolved — that's the operator's call. If a future edit to this step needs `checkout` or `stash` to work, the edit is wrong.
- **The opening snapshot and step 12 commit only a local-only brain, via the scripts.** On main with no remote, plain forward-only commits, never a push. Skipped/blocked/leftover outcomes are reported, not worked around — no hand-run `git add`/`commit` to force what the script declined.

## Anti-patterns

- ❌ Running this every session reflexively. Use `/briefing pulse` if you just want a status check.
- ❌ Hiding lint errors because they're "not blocking." If lint flagged 3 errors, list all 3.
- ❌ Skipping the dust-settled re-read. Per-tool return values are useful for tracing, but the rendered files are the source of truth for the summary.
- ❌ Writing prose paragraphs in the output. The block format in [Output](references/playbooks/output.md) is the contract.
