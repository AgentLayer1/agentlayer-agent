# Briefing and dashboards (steps 7–11)

## 7. Read the dust-settled state

After all mutations above, both `projects/TASKS.md` and the lint report at `.state/cache/lint.md` are current — `TASKS.md` auto-regenerates on every task mutation (flywheel's closes/updates already rewrote it), and `task_scan` is read-only, so post-scan state equals post-flywheel state. Read them once each — these are your sources for the summary, not the per-tool return values:

```
Read <HOME>/projects/TASKS.md
Read <HOME>/.state/cache/lint.md
Read <HOME>/knowledge/memory/index.md   # for narrative context
```

**Write the tasks summary.** With TASKS.md read, rewrite its summary block `by sync`, as [references/tasks-summary.md](../tasks-summary.md) describes. The dashboard refresh in step 11 redraws the sidebar with it.

## 8. Pull the attention queue

Invoke the `attention` skill with `refresh` (its [refresh](../../../attention/references/playbooks/refresh.md) playbook,
via the Skill tool) so the home attention view carries what's waiting on the operator right now: their pull
requests, the reviews they owe, and with Slack connected the replies they owe and the external threads waiting. Run it on every sync, not
only in the morning: the queue is the part of attention that goes stale fastest. Inside sync, skip the
playbook's first-run offers and its card; carry its QUEUE line into the output's 🎯 Attention line, and its
`Replies I owe` and `External threads waiting` items and its unmapped channels into the `🔔 Slack` block. A source it can't read stays a note on
the page, never a failed sync.

Placed before the briefing on purpose: the morning brief reads attention through `attention_write`, so its picks
see the fresh queue, and step 11's dashboard render shows it.

## 9. Session radar

Invoke the `attention` skill with `checkpoint all` (the all-sessions half of its
[checkpoint](../../../attention/references/playbooks/checkpoint.md) playbook, via the Skill tool, default 24h window) — a snapshot of the sessions on every host scoped to the HOME plus the code tree
(the playbook's default multi-root scope), so the sync run
leaves behind a dated record of which threads were live and where each stood. It owns
the radar end to end: scans the sessions, writes each one's checklist, renders the
cards, and persists the report (`category: 'radar'`). Skip only if it reports zero
sessions. Don't reimplement its steps inline — the playbook is the single source of truth.

Placed before the briefing on purpose: the briefing's picks read the newest radar report for the
sessions waiting on the operator, so it sees this run's, and the report lands in `reports/index.md`
before step 11's dashboard render picks it up.

## 10. Briefing

Resolve which briefing to run: the explicit `morning`/`evening` arg wins; with no arg use the catch-up-aware auto-selection from [`## Arguments`](../../SKILL.md#arguments) (morning if none ran today and it's 3am–9pm, else evening), including its skip of a briefing a heartbeat job on duty writes: when that leaves none, skip this step, and the header says the heartbeat writes it. Then inline the matching protocol:

- `morning` → run the [morning](../../../briefing/references/playbooks/morning.md) playbook **in full** — render every section of its compose template (🌅 header and the day's line · 🎯 Picks · 📦 Drafted · 📈 Goals · 🏗️ Projects · 🕸️ Stale · 🌐 Signals · 📰 News · agent-emoji sign-off), 400–600 words, the part through the picks under 150. **Step-7 reuse is narrow:** only the task/thread/scan + memory-index context is already in hand — don't re-query *those*. You still owe the briefing's other inputs: Glob + read today's raw sessions, the project-delta `find` + `git log`, the last-7-days briefings novelty check, and **2–4 focused `mcp__plugin_agentlayer_agent__web_search` clusters** (the plugin's Perplexity-backed tool; without `PERPLEXITY_API_KEY`, the briefing's built-in-search fallback) **— including a geopolitics cluster plus any region or community the operator's signal topics name, not just the work-signal one**. Then **call `report_write` per the playbook's `## Persist` section** — compose-without-persist is a bug (not done until `reports/index.md` shows today's entry). Do **not** collapse the sections into a prose summary; match the depth of a standalone briefing.
- `evening` → run the [evening](../../../briefing/references/playbooks/evening.md) playbook **in full** — its complete section template, not a summary. Narrow step-7 reuse (task/memory context already loaded); still pull today's git log + closed-today tasks + raw sessions. Evening intentionally skips 🌐 Signals / 📰 News (scoped to closing the day). Then **call `report_write` per the playbook's `## Persist` section** — not done until persisted.

An operator who wants no briefing at all says so (e.g. "sync only").

## 11. Regenerate the dashboards (last)

This is the final step — it runs **after** the briefing, on purpose. `dashboard.html`'s News section is harvested from `reports/briefings/*.md`, and the Reports tab reads `reports/index.md` — both of which step 10 just wrote. Rendering here (rather than before the briefing) is what lets the dashboard show the current run's news and report entry instead of the previous run's. By now every upstream producer has run: compile, lint, flywheel mutations, scan, the session radar, and the briefing.

First, when `<HOME>/projects/finances/entities/` exists, rebuild the finances page from its statements, so the main dashboard links a current one:

```bash
bun "<plugin root>/skills/finances/scripts/page.ts"
```

Then one call rebuilds both `<HOME>/dashboard.html` and `projects/TASKS.md` — call it once here, nowhere else in sync. It runs even for "sync only" (it just won't have new briefing news to pick up). Pass `sync: true` so the tool records this run as the last sync before it renders: the dashboard's last-sync age and the sync notice (the banner line, or the row above the prompt) both read that stamp.

```
mcp__plugin_agentlayer_agent__dashboard  { sync: true }
```

Returns `{ path, bytes, sidebar, tasks: { active, blocked, overdue, stale, closedRecent } }`. One call, no judgment needed.
