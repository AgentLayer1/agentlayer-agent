---
name: slack
description: >
  Read-only Slack, never posts. Triggers on "slack pulse", "what's happening in Slack", "pull this Slack thread",
  "search Slack for", "sort new channels".
allowed-tools: mcp__plugin_agentlayer_agent__slack_whoami, mcp__plugin_agentlayer_agent__slack_channels, mcp__plugin_agentlayer_agent__slack_history, mcp__plugin_agentlayer_agent__slack_batch_history, mcp__plugin_agentlayer_agent__slack_thread, mcp__plugin_agentlayer_agent__slack_search, mcp__plugin_agentlayer_agent__slack_waiting, mcp__plugin_agentlayer_agent__report_write, Skill(agentlayer:configure-skills), Read, Write, Edit, Glob, AskUserQuestion
---

# Slack

Read-only access to Slack, built on the Slack pack's `slack_*` MCP tools (per-operator user-token OAuth, no DMs, no writes), in **every workspace the operator has signed in to**. This skill handles the **multi-channel composition** the agent does on natural-language queries; the MCP tools do the reads.

**Reads go through MCP tools, not the CLI's `slack` commands over Bash.** The sign-ins live under the deny-gated `.state/secrets/`, which the Bash sandbox can't read; the MCP server runs unsandboxed, so the tools read them fine.

| Read | MCP tool |
|---|---|
| Who and where: every signed-in workspace | `slack_whoami` |
| List channels | `slack_channels` |
| One channel's history | `slack_history` (`channel`, `since`, `limit`) |
| Many channels at once | `slack_batch_history` (`channels[]`, `since`, `limit`, `outDir` for big scans) |
| A thread | `slack_thread` (`url`, or `channel` + `thread_ts`) |
| Search | `slack_search` (`query`, `in`, `since`) |
| What's waiting, and channels missing from the maps | `slack_waiting` (`channels`, `since`, `after`) |

**Workspaces.** There is no default workspace. A link names its own (`acme.slack.com/archives/…`), a channel id is found in whichever workspace has it, and a `#name` is looked up in every workspace: one that more than one has is reported as `ambiguous`, and one a workspace that couldn't be read might also have is `unchecked`, never guessed. Every tool takes `workspace` (the subdomain, team id or name `slack_whoami` shows) to narrow to exactly one; every multi-workspace read (`slack_channels`, `slack_search`, `slack_batch_history`, `slack_waiting`) tags each item with its `workspace` and lists what it couldn't read under `unavailable`. A workspace or channel under `unavailable` was not read: it is never quiet, never "all clear", and its channels are never "left".

`bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" slack auth` stays a CLI command (interactive OAuth) that the operator runs from their own terminal, once per workspace, walked through by `/agentlayer:configure-skills` → Slack. The skill never shells out for reads.

## Invocation

| Form | Behaviour |
|---|---|
| `/agentlayer:slack` (no args) | **Full pulse.** For each workspace, scan every categorised channel in its map (excluding `Reference (opt-in)`) for the last 24h, filter for signal, compose the brief, save it to `reports/slack/`. |
| `/agentlayer:slack <category>` | A pulse for one category, e.g. `/agentlayer:slack external`. Same flow, narrower scope. |
| `/agentlayer:slack <workspace>` | A pulse for one workspace, when the argument names one `slack_whoami` lists. |
| `/agentlayer:slack sort new channels` | Only the diff-and-extend below, for every workspace, then a one-line report of what it filed. Sync's Slack-channels pick runs this. It reads channel names and topics, never messages. |
| `/agentlayer:slack <freeform>` | Natural language: "what's stuck in #ext-acme", "search for INV-1042", "pull this thread <url>". Route to the right tool or flow per Composition below. |

Single-channel asks (`what happened in #team-eng today`, or a pasted channel link) skip the multi-channel flow and go straight to `slack_history`.

## Pre-flight

Call `slack_whoami`. If it returns `connected: false` (never signed in), say `Run bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" slack auth from your terminal first (or /agentlayer:configure-skills → Slack)` and stop. Otherwise it lists each workspace: one with `ok: false` carries its error and the command to sign in again; name it in one line and carry on with the rest. An `EACCES`/`EPERM` deny-gate message means something shelled out to the CLI: use the `slack_*` tools instead.

Then check the maps (below): a `slack-channels*.md` in `<HOME>/knowledge/concepts/` with no `slack_team` belongs to no workspace yet. With one workspace signed in, stamp it with that workspace's `team_id`; with several, ask which one with `AskUserQuestion` (the workspaces as options, plus *None, leave it*). Stamp means adding `slack_team: <team_id>` to its frontmatter; the file keeps its name.

## Source of truth: one map per workspace

Each workspace has its own map in `<HOME>/knowledge/concepts/`, which the operator curates: a new one is `slack-channels-<workspace>.md`, and a home's first may still be `slack-channels.md`. **The `slack_team` frontmatter is what ties a map to its workspace**; the file name is only a label, so a workspace renamed in Slack keeps its map.

```markdown
---
title: Slack Channels — acme
slack_team: T0123ACME
updated: <date>
---

# Slack Channels — acme

How the agent groups the acme Slack workspace. Auto-populated on first sign-in; new
channels you join land in **Uncategorized** for triage.

## Team
- team-eng
- team-ops — on-call and deploys

## External
- ext-acme — Acme Corp, shared channel
- ext-globex — Globex, shared channel

## Reference (opt-in)
- general
- industry-news

## Uncategorized
- ext-initech — joined 2026-01-15
```

**Parsing rule:** each `## <Section>` is a category; each `- <channel-name>` bullet (optional `— note`) is a channel of that workspace. `Uncategorized` and `Reference (opt-in)` are built in: Uncategorized is the triage inbox, and Reference is left out of default scans unless the operator asks for it. The operator can add sections of their own.

**External channels.** `slack_waiting` (the attention queue's `External threads waiting`) scans, in each workspace, the channels under every section whose name starts with **External**: channels shared with another organization, or with guests. It also returns `unmapped`, per workspace, the channels the operator is in that the workspace's map doesn't list (`null` when it has no map yet), so sync can flag a new join before it goes unchecked.

## Lifecycle

### First run in a workspace: bootstrap its map (autonomous, review after)

For each workspace with no map:

1. Call `slack_channels` with its `workspace` (each entry has `name`, `id`, `is_private`, `topic.value`, `purpose.value`).
2. Classify each channel with the three tiers below.
3. Write `slack-channels-<workspace>.md` with `slack_team` set to its `team_id`. Confident placements go in their section; the rest go to `Uncategorized` with `— TODO categorise`.
4. Say one line: `Bootstrapped <PATH> — <N> channels (<X> categorised, <Y> in Uncategorized). Review and adjust if needed.` Don't paste the file.

### Every later run: diff and extend

Before any multi-channel operation (and as the whole job of `sort new channels`), per workspace:

1. Read its map and call `slack_channels` with its `workspace`.
2. Channels in Slack but not in the map are new joins. Classify each with the three tiers.
3. **Append, never overwrite.** A new channel goes into its matching section, or into `Uncategorized` with `— joined <date>`. Never move a channel out of a section the operator placed it in, and never rewrite their notes.
4. If the map changed, say one line: `Added <N> new channels to <workspace> (<X> auto-categorised, <Y> uncategorised).`

## Three-tier classification

First confident match wins. Use `topic` and `purpose` when the name misleads.

**Tier 1: strong name signals.**
- `eng | dev | platform | infra | code | incident | alerts | oncall | deploy | ci` → **Team**
- `ext- | -ext | shared | partner | client | customer`, or the channel is shared with another organization → **External**
- `general | random | announcements | industry-news` → **Reference (opt-in)**

**Tier 2: learn from the operator's own entries.** If `ext-acme` and `ext-globex` sit in **External**, a new `ext-initech` goes there too. Read the sections (of this workspace's map first, then the others') and infer the pattern; the operator's curation is the signal, not a fixed regex.

**Tier 3: topic and purpose.** If they plainly match a section, place it there. Still ambiguous → **Uncategorized**. Don't guess.

The tiers describe how a person would read the names, not hard rules: place by convention or by topic when the name alone misleads.

## Uncategorized ≥ 7

Before a multi-channel operation, count `## Uncategorized` in each map. At 7 or more in a workspace, ask first with `AskUserQuestion`:

> ⚠️ <workspace> has N uncategorized Slack channels (`foo`, `bar`, …). Triage them first, or scan with best guesses?

- **Triage now**: show each channel's name, topic and your guess; apply the operator's answers to the map in one batch.
- **Proceed best-effort**: use tier guesses for this query only, leave the map alone, and note "(N channels guessed at)".
- **Skip uncategorized this time**: scan the categorised channels only.

Below 7, include them silently under their likeliest category.

## Composition

"What's happening with external channels in the last day":
1. Read each workspace's map → its channels under **External**.
2. **One `slack_batch_history` call per workspace**: `{ channels: [...], workspace, since: '24h' }`, so a name two workspaces share is never ambiguous. For big scans pass `outDir` (one JSON file per channel, named `<workspace>.<channel id>.json`, and a summary back) and read the files. Looping `slack_history` re-resolves the channel list each time; keep it for single channels.
3. Filter for signal: drop acks (`👍`, `ty`, `ok`), drop bot posts unless they're an incident, deploy or alert, drop threads the operator already answered. Keep unanswered questions, errors, asks, decisions and blockers.
4. Compose the brief by workspace, then by channel, most urgent first.

"Show me #ext-acme today" → `slack_history` with `{ channel: 'ext-acme', since: '1d' }`; if it comes back ambiguous, ask which workspace.
"Read this channel <link>" → `slack_history` with `{ channel: '<link>' }`.
"Search Slack for INV-1042" → `slack_search` with `{ query: 'INV-1042', since: '7d' }` (every workspace).
"Pull this thread <url>" → `slack_thread` with `{ url }`.

## Persisting the output

**Multi-channel pulses are saved with `report_write`**, then shown in chat:

```
report_write({
  category: 'slack',
  slug: 'pulse',                 // or the category: 'external', 'team'
  title: 'Slack pulse — last 24h',
  skill: 'agentlayer:slack',
  status: 'findings',            // 'clean' when nothing is actionable, 'critical' for a drop-everything item
  body: <the brief, no frontmatter>,
  tags: ['slack', 'pulse'],
  extra: { workspaces: ['<workspace>', …], window: '24h', channels_scanned: <N>, channels_with_activity: <M> }
});
```

Show `📄 Saved to <path>` with the absolute `path` it returns. Single-channel reads, threads and searches aren't saved unless the operator asks. Anything durable a pulse turns up goes to `knowledge/raw/inbox/` (via `capture`) or a task; the report stays the snapshot.

## Output format

Channel names go in backticks with **no leading `#`**: markdown readers take `#name` for a tag. With one workspace signed in, leave out its heading.

```
<agent emoji> Slack — <window>

## <workspace>, as @<operator there>

🤝 External (<N> channels, <M> threads)
  - `ext-acme` · @<user> · <iso>
    > <one-line summary>
    Action: <reply, file a task, hand to someone>

🧱 Team (<M> threads)
  - `team-eng` · @<user> · <iso>
    > <summary>
    Action: <…>
```

Skip empty categories and quiet workspaces (read, and nothing actionable). Name every workspace or channel under `unavailable` with its error, in one line at the end. Nothing actionable anywhere and nothing unavailable: `Slack — all clear (<window>, <N> channels in <W> workspaces scanned).`

## Anti-patterns

- ❌ Reading DMs, or trying to. The token lacks the scope and the tools don't expose it.
- ❌ Searching for a file or attachment: `slack_search` doesn't index them, so a miss proves nothing. Ask for the message link.
- ❌ Shelling out to the CLI's `slack history|thread|search` for reads. Use the tools.
- ❌ Drafting replies to send. This skill surfaces; the operator decides and posts.
- ❌ Quoting more than one line of any message. Slack is a pointer, not a quote source.
- ❌ Moving channels the operator placed, or nagging about triage below 7 uncategorized.
- ❌ Guessing the workspace of an ambiguous name. Ask, or use the link.

## Refuse

- Posting, reacting or DMing: refuse; the tools are read-only and the token can't post.
- Channels the operator isn't in: say they aren't a member in any signed-in workspace and to join first.

## Notes

- Every read logs to `<HOME>/.state/logs/app.log` under `[💬 slack]`.
- Refresh tokens expire after 30 days unused. A workspace `slack_whoami` lists with `ok: false` names the command to sign in to it again.
- The operator's edits to the maps are theirs: the agent appends, never rewrites.
