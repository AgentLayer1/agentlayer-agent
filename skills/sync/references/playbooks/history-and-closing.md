# History and closing (steps 12–13)

## 12. Commit the brain history

Everything above has now written its outputs — compiled knowledge, lint fixes, task mutations, reports, the freshly rendered dashboards. Commit them, so the brain's git history records the run instead of waiting for the operator to remember (they never do). The opening snapshot already holds what the home had before the run, so these commits are the run's own changes:

```bash
bun "<plugin root>/skills/sync/scripts/commit-brain.ts" --release=<lock>
```

`<lock>` is the token the opening snapshot returned; the script frees the sync lock after committing, whatever the commit's status, so the next sync or refresh can start. A run that never reaches this step leaves its lock to go stale after an hour without progress.

The script is the guard, not the model: it commits **only** when the HOME repo is on `main`/`master` with **no remote configured** — a remoted brain is the operator's own push workflow, out of scope — and it never pushes or amends. Changes are grouped into ordered commits so history stays legible: `Sync: update knowledge` (the knowledge root + root identity files), `Sync: update projects`, `Sync: save reports`, `Sync: update state` (runtime dir, `.claude`, dashboards, plus any other tracked edit as catch-all). `.gitignore` still fences secrets. Untracked files outside those roots are never committed — they come back in `leftUncommitted` for the report; a stray scratch file shouldn't enter history silently. The guard matrix lives in `scripts/commit-brain.test.ts`.

Read the JSON into the `💾 Brain` output line. `CLEAN` and the `SKIPPED_*` statuses are one neutral clause, never dressed up as problems. `NOT_A_REPO` means history is off (or its folder is gone, which its `detail` says), and `SKIPPED_NO_SNAPSHOT` means its setup stopped before the first snapshot (sync never makes that one): either way one neutral clause pointing at `/agentlayer:history`, which finishes it. `SKIPPED_LINK_MISSING` means a synced folder deleted the home's one-line `.git` link: one clause saying the next session start or `/agentlayer:history` restores it. `SKIPPED_OTHER_HOME` means this folder's link points at another folder's history (a copied home): surface its `detail` and never commit around it. `COMMIT_BLOCKED` means git couldn't write the repo — surface its `detail`, which carries the likely fix (history kept outside the folder needs its grants, which the history skill records); don't hand-run git to force the commit through. The closing interview's own task mutations (step 13) land in the next sync's opening snapshot — that's fine.

## 13. Closing interview — what's next (only when something's actionable)

After the output block (see [output](output.md)), turn the surfaced backlog into a decision. **Gate first:** skip the interview entirely on a clean bill — no overdue/stale item flagged for action, no stalled task from the flywheel, no priority bump, no closed handed-off issue, no cadence due, no unmapped Slack channel, no pending upgrade, and an empty "Suggested next moves" list. The interview exists to act on what sync surfaced; with nothing surfaced, end on the output block (the `✅ Sync complete` one-liner) and stop.

**Self-review first, on its own.** When step 6's cadence check listed a `self-review…` item, ask about it before anything else, in its own `AskUserQuestion`: "<label> is due (last run <lastRun, or never>; <the 🧹 Brain counts> waiting)", with **Run it now** · **Tomorrow** · **Skip this month**. When only `self-review rules` is due, ask "<label> is due (last run <lastRun>); the brain pass ran <brainLastRun from `.state/review.json`>" without the Brain counts, so a review that just ran is never read as one that didn't.

- **Run it now** → skip the rest of this interview: the review is the next move. Run self-review through the Skill tool (`agentlayer:self-review` with the rest of `invoke` as its argument, e.g. `brain`). When `invoke` includes the brain pass (`self-review`, `self-review brain`), hand it the flywheel's stalled tasks, which it asks first. For `self-review rules`, which has no place for them, ask the stalled-task questions (3 and 4 below) in their own call and apply them before starting it.
- **Tomorrow** → `bun "<plugin root>/skills/sync/scripts/review-defer.ts" tomorrow`. **Skip this month** → the same script with `skip`. Then continue with the interview below, unchanged.

Self-review is never one of question 1's options.

When there *is* something to act on, end with a single `AskUserQuestion` call carrying two questions, plus one per stalled task (questions 3 and 4 below). When stalled tasks are the only thing surfaced, ask just those.

1. **"What do you want to tackle next?"** (`multiSelect: true`, so the operator can pick several) — options are the concrete candidates sync already surfaced in steps 6–7: the 2–3 "Suggested next moves", plus any overdue/stale item flagged for action, a line from the flywheel's Untracked work ("File a task for <stream>"), a task whose handed-off issue closed ("Close <id>: <owner/repo>#<n> closed as completed"; with **Act now**, `task_close` for completed and `task_update` to `cancelled` for not planned), the due cadence (`/goals week interview`, `/goals month`, `/goals year`, `/roadmap`, `/helpdesk <routine> <slug>`), new App Store reviews to check (`/helpdesk reviews <slug>`), the GitHub sweep when step 6 offers it ("Run the GitHub sweep: <n> replies owed, <n> new"), new Slack channels the map doesn't list ("Sort <n> new Slack channels into the map"), or the pending `/upgrade`. Each label is the action itself ("Nudge X on ticket Y", "Run /upgrade"); the description says why it's surfacing now. Pull these straight from state you already read — don't invent options the sync didn't produce. Cap at four; lead with the highest-leverage one. A due `roadmap` always takes the first slot, and stands in for a due `goals year` when the Yearly Goals block is missing or from an earlier year, since its build runs that interview first. A stalled task is never an option here; it gets its own question below.

   **Freshness gate — verify every candidate against current ground truth before offering it (do NOT skip).** The failure mode here is offering something the operator *already did*, often in the very sessions this sync just compiled. The Pending list in `memory/index.md`, the cadence watermarks, and even today's briefing are lagging views — a task can be closed, a bug already fixed, or a chore already handled between when that state was written and now. So for each candidate, confirm it's still open against the freshest source before it earns a slot:
   - **Task-backed candidate** → re-read the task's frontmatter `status` (a `done`/`cancelled`/`blocked`-on-someone-else task is not a "tackle next"). Prefer items whose status/thread you touched *this run* (flywheel step 5) over anything read only from the stale Pending list.
   - **"Did X get done already?" candidate** (a surfaced bug, a noisy log, a cleanup) → this is exactly the "derived state ≠ source of truth" trap. Check the actual artifact — grep the code, read the file, pull the live log/metric — or scan today's compiled sessions for the fix. If it was handled (even minutes before this sync), drop it. When you can't cheaply verify, phrase it as a *verification* step ("confirm X is still an issue"), never as a bare "do X".
   - **Cadence/upgrade candidate** → only surface if the step-6 check *this run* said it's due (watermark null/stale) AND you didn't see it satisfied in today's sessions. A cadence the operator just ran or consciously skipped is not a fresh suggestion.
   - **Prefer today's deltas.** The best next-move candidates come from what *moved* this run — a task closed today that unblocks a dependent, a follow-up the just-compiled sessions explicitly named as "next", a flag raised in the briefing. Rank those above anything lifted from long-standing Pending bullets. If freshness-checking empties the list, offer fewer options (or none — re-gate: a fully-verified-empty list means skip the interview).
2. **"Act on them now, or queue them as tasks?"** — options `Act now` / `Queue as tasks`. The answer applies to every pick.
3. and 4. **One question per stalled task** from the flywheel (step 5), most overdue first, at most two; the rest stay listed in its report. Each names the task and how long it's been overdue, with the options and their effects from the flywheel's step 9 (Push a week · Park · Blocked · Cancel). Before asking, re-read each one's frontmatter: step 6 or a concurrent session may have moved it, and a task no longer open or active, or updated today, is dropped from the questions. Apply each answer as that step says; an unanswered question changes nothing. The task's `updated` moves to today, so it isn't stalled on the next run.

Apply the stalled-task answers first, so nothing below can skip them. Then honor the second answer:

- **Act now** → do the picks this session, one after another in the order they were offered. External/outbound actions (emails, messages, public posts, `git push`, anything that leaves the machine) still confirm first per the operating rules — an interview pick is not standing authorization for those.
- **Queue as tasks** → for each pick: if it maps to an existing task, `task_thread` a note and bump priority/status as fitting; otherwise `task_create` one. Confirm each id/title back in one line, then stop.

**What's left waits in the inbox.** Once the answers are applied, or when the interview ended on self-review's **Run it now**, post what sync found and isn't being done now with one `proposal_add` call (no `responsibility`): each candidate question 1 offered that the operator didn't pick, or would have offered, and each pick whose answer collapsed to its slash command (a helpdesk routine, `upgrade`). Task-backed candidates and stalled tasks stay out: the task is the record, and the heartbeat's `tasks` job proposes it. A goals or self-review cadence whose card job shows on in `bun "<plugin root>/src/cli.ts" responsibility list` stays out too, since that job posts its own card. One card each, under a stable source, so a later sync's same finding is refused as already waiting:

| What sync found | Source | Start's prompt |
|---|---|---|
| New App Store reviews | `sync:appstore:<slug>` | `/agentlayer:helpdesk reviews <slug>` |
| GitHub replies owed | `sync:github-sweep` | `/agentlayer:engineer sweep` |
| A helpdesk routine due | `sync:helpdesk:<routine>:<slug>` | `/agentlayer:helpdesk <routine> <slug>` |
| A goals or roadmap cadence due | `sync:cadence:<invoke>` | `/agentlayer:<invoke>` |
| A pending upgrade | `sync:upgrade` | `/agentlayer:upgrade` |
| New Slack channels | `sync:slack-channels` | `/agentlayer:slack sort new channels` |
| A suggested next move | `sync:next:<a short slug of it>` | the move, as the prompt a fresh session needs |

The card's title is the option's label, its trigger the description's why-now, its reach what Start runs and touches. A refusal (already proposed, started in the last day, dismissed in the last week) is the deck working: mention none of them. With nothing left, make no call.

**Cadence and upgrade picks:** a due goals cadence picked with **Act now** runs through the Skill tool (`agentlayer:goals` with the rest of `invoke` as its argument, e.g. `week interview`), a due `roadmap` runs `agentlayer:roadmap` the same way, and **Queue as tasks** files it like any other pick. A tax close needs the operator's documents, a finances import may need them to name an account or confirm a PDF, a helpdesk routine (the reviews check included) reads untrusted ticket or review text, and `upgrade` chains sync itself, so sync invoking it would recurse: for those four, both answers collapse to the same thing — surface the exact slash command for the operator to type.

**The GitHub sweep pick:** **Act now** runs the engineer skill through the Skill tool (`agentlayer:engineer` with `sweep`), which drafts the replies and posts nothing; **Queue as tasks** files it like any other pick.

**The Slack channels pick:** **Act now** runs the slack skill through the Skill tool (`agentlayer:slack` with `sort new channels`), whose diff-and-extend files each unmapped channel into its section of `slack-channels.md` and reads no message text; **Queue as tasks** files it like any other pick.
