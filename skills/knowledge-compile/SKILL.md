---
name: knowledge-compile
description: Compile raw session logs, feedback, and inbox items into structured wiki articles. Orchestrated in this session — MCP returns work items, Claude synthesizes, MCP confirms. Triggers on "compile my knowledge", "process the inbox", "absorb today's sessions", or /knowledge-compile.
allowed-tools: mcp__plugin_agentlayer_agent__compile_status, mcp__plugin_agentlayer_agent__compile_next, mcp__plugin_agentlayer_agent__compile_write, mcp__plugin_agentlayer_agent__capture, AskUserQuestion, Read, Write, Edit, Glob, Grep, Bash
---

# Compile

> **Plugin root.** Claude Code fills in `CLAUDE_PLUGIN_ROOT`; Codex leaves it unset. Under Codex, read every `CLAUDE_PLUGIN_ROOT` path in this skill as the plugin root the session context names, or, in a session without one, as this skill's base directory two levels up (the `<skill>` block's `<path>`).

Compile raw inputs from `<HOME>/knowledge/raw/` into structured wiki articles. The orchestration loop runs in **this session** — the MCP server is pure I/O, no LLM calls.

## Lock

Only one compile, sync or brain refresh runs in a home at a time, since two would compile the same sessions into memory twice. Before the loop, take the home's sync lock:

```bash
bun "${CLAUDE_PLUGIN_ROOT}/skills/knowledge-compile/scripts/compile-lock.ts" take
```

It returns `{ "lock": "<token>" }`, or `{ "status": "SYNC_RUNNING", "holder": { kind, startedAt, lastProgressAt, freesAt } }` when another run holds it. Then compile nothing and ask the operator in one `AskUserQuestion`, "A <holder.kind, `refresh` read as the heartbeat's brain refresh> has been running since <startedAt as HH:MM> (last progress <lastProgressAt as HH:MM>)", with **Wait for it** (recommended) and **Take over: it was stopped**. Wait ends the run with that one line; a sync compiles what's pending anyway. Take over reruns `take --take-over`. Under no other answer is `--take-over` passed.

When the run ends, however it ends (done, an error stop, after the gap pass), release the lock with the token `take` returned:

```bash
bun "${CLAUDE_PLUGIN_ROOT}/skills/knowledge-compile/scripts/compile-lock.ts" release --token=<lock>
```

A run that never releases it leaves the lock to go stale after an hour without progress.

## Loop

1. Call `mcp__plugin_agentlayer_agent__compile_status` to see what's pending.
2. Call `mcp__plugin_agentlayer_agent__compile_next`:
   - If `done: true`, you're finished. Stop.
   - Otherwise, item is `{ itemId, kind, fileName, prompt, meta }`. `kind` is `session` | `feedback` | `inbox`.
3. Read the `prompt` field. It holds the raw source (or the path to read it from), the task and the paths to write to. It does not hold the manual, `USER.md`, the wiki index or any article: the first three are already in your context, and you `Read` each article before updating it.
4. Perform the work the prompt instructs — using Read to inspect existing articles, Write/Edit to update them. Common outputs:
   - New entries in `<HOME>/knowledge/memory/YYYY-MM-DD.md` (daily memory; 14-day retention)
   - Updates to `<HOME>/knowledge/memory/index.md` (active threads, recent decisions, learnings)
   - New or updated `<HOME>/knowledge/concepts/<slug>.md` (cross-cutting patterns)
   - Updates to `<HOME>/knowledge/user/<facet>.md` (durable facts about the operator), and to `<HOME>/USER.md` only when its headline changes
5. After all edits land, call `mcp__plugin_agentlayer_agent__compile_write` with the `itemId`. State is updated: session items advance chunk counter (or promote on last chunk); feedback marks hash; inbox items archive the source file.
6. Goto step 2.

## Gap pass (on completion)

When the loop ends (`compile_next` returns `done: true`) **and at least one item was compiled this run**, do one editorial pass over the wiki you just updated and refresh the knowledge-gap list. Synthesis is only half the job — naming the holes is the other half. (This is the "what the brain doesn't know yet" idea: surface gaps so the operator can fill them.)

1. Re-read `<HOME>/knowledge/index.md` and `<HOME>/knowledge/memory/index.md` (both current after this run).
2. Judge the wiki as a whole and surface up to **7** items across three kinds:
   - **stale** — a dated/status-bearing fact that current context has outrun (a "pending" since resolved, a deadline now past, a "target X" that already happened).
   - **contradiction** — two articles asserting incompatible facts.
   - **missing** — a fact strongly implied across the corpus but never recorded (a decision referenced everywhere with no source, a project with threads but no README fact).
3. Overwrite the `## Open Questions` section of `<HOME>/knowledge/memory/index.md` with the result (create it directly above `## Daily Memory` if absent). **Overwrite, never append** — this is *derived state*, regenerated each compile so filled gaps drop off and unfilled ones persist. Hard cap 7. If nothing qualifies, write `_None — wiki is internally consistent as of <date>._`.

Format each as one line: `- **[stale|contradiction|missing]** <the gap — and where it shows up>`.

Those three kinds are the only ones. A gap that got filled drops off the list; never carry it forward as `[resolved]`.

Then the index itself: for up to ten entries of `<HOME>/knowledge/index.md` that run over 200 characters, longest first, read the article, add to it any clause of the entry it lacks, and cut the entry to one line saying what the article is about. Nothing is dropped: what the entry said now lives in the article.

Do **not** invent gaps to hit a quota. Most runs surface 0–3. This is a judgment pass, not a checklist. Because `memory/index.md` is auto-loaded every session, the list becomes ambient context — no briefing wiring needed.

## Boundaries

- **Do not modify the raw source file.** The session log, feedback log, or inbox item under `raw/` is the input; never edit it. The one write under `raw/` is the `capture` call a session item's prompt asks for, which appends an operator's correction to the feedback log. Compilation produces *new or updated wiki articles* and (for inbox items) archives the source via `compile_write`.
- **Never write `knowledge/public.md`.** It is the operator's list of what may leave the machine in a web search, and only they add to it.
- **One itemId at a time.** Sessions may chunk: `meta.totalChunks > 1` means multiple `compile_next` calls for the same file. The prompt already contains only the current chunk's content — synthesize only what's in this chunk.
- **Idempotency is enforced by hash.** If the source hasn't changed since the last successful compile, `compile_next` won't return it again.

## Stop conditions

- `compile_next` returns `{ done: true }` — work complete.
- Three consecutive errors from any MCP call — stop and surface the error.
- The user interrupts.

Each ends with the lock released (see Lock).

## Why this shape

If the synthesis were called inside the MCP server (via the Anthropic SDK), it would bill against API quota. By returning the prompt to the calling Claude Code session, the synthesis runs as a turn in your TUI — billing against your **subscription pool**. The MCP server is pure I/O + state; no LLM call ever happens inside MCP tool handlers.
